"""Anonymous Agent-Reach CLI for public material. Never inherit account tokens."""
from html.parser import HTMLParser
import ipaddress
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlencode, urlsplit

root = Path(__file__).resolve().parents[1]
home = root / ".agent-reach"
system = Path(os.environ["SystemRoot"]) / "System32"


def environment():
    env = {k: os.environ[k] for k in ("SystemRoot", "TEMP", "TMP", "NO_PROXY") if k in os.environ}
    env.update(PATH=str(system), HOME=str(home), USERPROFILE=str(home),
               PYTHONUTF8="1", PYTHONIOENCODING="utf-8", PYTHONNOUSERSITE="1")
    for key in ("HTTPS_PROXY", "HTTP_PROXY"):
        value = os.getenv(key)
        if value:
            url = urlsplit(value)
            if url.scheme != "http" or not url.hostname or url.username is not None or url.query or url.fragment or url.path not in ("", "/"):
                raise ValueError("UNSUPPORTED_PROXY")
            env[key] = value
    if os.getenv("ALL_PROXY") and not env.get("HTTPS_PROXY"):
        raise ValueError("SET_HTTP_CONNECT_PROXY")
    for key in ("SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE"):
        value = os.getenv(key)
        if value:
            path = Path(value)
            if not path.is_absolute() or not (path.is_dir() if key.endswith("_DIR") else path.is_file()):
                raise ValueError("INVALID_CA_PATH")
            env[key] = value
    return env


def get(cmd, env):
    result = subprocess.run(cmd, env=env, cwd=home, capture_output=True, timeout=25)
    if not result.stdout:
        return {"error": {"code": "EXIT_" + str(result.returncode)}}
    return json.loads(result.stdout)


def classify(data):
    error = data.get("error") or {}
    attempts = (data.get("meta") or {}).get("attempts", [])
    msg = " ".join(str(x.get("message", "")) for x in [error, *attempts]).lower()
    code = error.get("code", "UNKNOWN")
    wait = max([x.get("retry_after_seconds", 0) for x in attempts] + [error.get("retry_after_seconds", 0)])
    hint = re.search(r"Wait (\d+) seconds", error.get("hint") or "")
    if hint:
        wait = max(wait, int(hint[1]))
    if code == "RATE_LIMITED" or "429" in msg:
        return "RATE_LIMITED", wait
    if "403" in msg or "forbidden" in msg:
        return "HTTP_403", wait
    if "certificate" in msg:
        return "CERTIFICATE_ERROR", wait
    if wait or any(x.get("skipped") for x in attempts):
        return "COOLDOWN", wait
    if "eof" in msg or "reset" in msg or "timed out" in msg or code == "TIMEOUT":
        return "TRANSIENT_NETWORK", 0
    return code, 0


def primary(channel, query):
    if channel == "page":
        u = urlsplit(query)
        host = (u.hostname or "").lower().rstrip(".")
        if u.scheme != "https" or u.username is not None or u.port not in (None, 443) or "." not in host or host.endswith((".localhost", ".local", ".internal")) or u.query or u.fragment or "\\" in query:
            raise ValueError("PUBLIC_HTTPS_ONLY")
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            address = None
        if address and not address.is_global:
            raise ValueError("PUBLIC_HTTPS_ONLY")
    env = environment()
    github = channel in ("repo", "github")
    args = ["github" if github else "web"]
    args += ["read", query] if channel in ("page", "repo") else ["search", query, "--limit", "3"]
    if github:
        args += ["--backend", "github-api"]
    trail = []
    for n in range(2):
        try:
            data = get([str(home / "Scripts/agent-reach.exe"), *args, "--timeout", "12"], env)
        except subprocess.TimeoutExpired:
            data = {"error": {"code": "TIMEOUT"}}
        if data.get("ok"):
            rows = []
            for item in data["items"]:
                if channel == "page" and re.search(r"(?im)^(?:warning:.*(?:403|forbidden)|403 forbidden|access denied|just a moment\.{3})", (item.get("text") or "")[:500]):
                    return dict(source="Agent-Reach", error="PAGE_ACCESS_DENIED", items=[])
                rows.append(dict(title=item.get("title"), url=item.get("url"), text=(item.get("text") or "")[:900],
                                 license=(item.get("raw") or {}).get("license")))
            return dict(source="Agent-Reach", backend=data["backend"], items=rows, retries=n, prior=trail)
        reason, wait = classify(data)
        trail.append(reason)
        if n or reason != "TRANSIENT_NETWORK" or channel == "page":
            break
        time.sleep(1)
        # Exa is the only web search backend. Channel-level rate limits still apply.
        if channel == "web":
            args += ["--backend", "exa"]
    out = dict(source="Agent-Reach", error=reason, items=[], prior=trail)
    if wait:
        out["retryAfterSeconds"] = wait
    if channel in ("github", "repo") and reason in ("RATE_LIMITED", "COOLDOWN", "HTTP_403"):
        out["next"] = "Use web with site:github.com for public references only. Wait before retrying the API."
    if channel == "github" and reason in ("UPSTREAM_BROKEN", "TRANSIENT_NETWORK", "NEED_SETUP"):
        url = "https://api.github.com/search/repositories?" + urlencode(dict(q=query, per_page=3))
        try:
            res = get([str(system / "curl.exe"), "-q", "-fsS", "--max-time", "9", url], env)
            if "items" not in res:
                out["fallbackError"] = res.get("error", {}).get("code", "REST_FAILURE")
                return out
            return dict(source="GitHub REST", agentReachError=reason, prior=trail, items=[
                dict(title=x["full_name"], url=x["html_url"], license=(x.get("license") or {}).get("spdx_id"),
                     text=(x.get("description") or "")[:350]) for x in res["items"]])
        except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as exc:
            out["fallbackError"] = type(exc).__name__
    return out


class Paragraphs(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paragraphs = []
        self.title = ''
        self.active = None

    def handle_starttag(self, tag, attrs):
        if tag in ('title', 'p'):
            self.active = tag
            if tag == 'p':
                self.paragraphs.append('')

    def handle_endtag(self, tag):
        if tag == self.active:
            self.active = None

    def handle_data(self, text):
        if self.active == 'title':
            self.title += text
        elif self.active == 'p':
            self.paragraphs[-1] += text


def public_document(url):
    # Only fixed documentation hosts. Do not follow redirects or use browser credentials.
    host = urlsplit(url).netloc.lower()
    if host not in ('docs.python.org', 'docs.github.com', 'example.com'):
        return None
    cmd = [str(system / 'curl.exe'), '-q', '-sS', '--max-time', '10',
           '--max-filesize', '2000000', '--proto', '=https', '-w', '%{http_code}', url]
    try:
        res = subprocess.run(cmd, env=environment(), cwd=home, capture_output=True, timeout=12)
        if res.returncode or not res.stdout.endswith(b'200'):
            return None
        doc = Paragraphs()
        doc.feed(res.stdout[:-3].decode('utf8'))
        text = ' '.join(' '.join(doc.paragraphs).split())
        if not text or not doc.title or re.search('forbidden|access denied|captcha|just a moment', doc.title, re.I):
            return None
        return dict(source='HTTPS', backend='curl', items=[dict(title=doc.title,url=url,text=text[:900])])
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None


def search(channel, query, public_index=False, detail=False):
    result = primary(channel, query)
    error = result.get("error")
    if public_index and channel == 'page' and error in ('TRANSIENT_NETWORK', 'UPSTREAM_BROKEN', 'COOLDOWN', 'RATE_LIMITED'):
        direct = public_document(query)
        if direct:
            direct['fallbackFrom'] = {k: result[k] for k in ('source', 'error', 'retryAfterSeconds') if k in result}
            result, error = direct, None
    if public_index and channel == 'web' and error in ('TRANSIENT_NETWORK', 'UPSTREAM_BROKEN', 'COOLDOWN', 'RATE_LIMITED'):
        site = re.fullmatch(r'site:github[.]com +(.+)', query.strip(), re.I)
        if site:
            alternate = primary('github', site[1])
            alternate['fallbackFrom'] = {k: result[k] for k in ('source', 'error', 'retryAfterSeconds') if k in result}
            alternate['repositorySearchOnly'] = True
            result = alternate
    # Do not resubmit a genuine empty result, or switch identities on quota errors.
    if public_index and channel in ("github", "repo", "page") and not (channel == "page" and error in ("RATE_LIMITED","COOLDOWN")) and error in (
        "TRANSIENT_NETWORK", "COOLDOWN", "RATE_LIMITED", "UPSTREAM_BROKEN",
        "PAGE_ACCESS_DENIED", "HTTP_403", "NEED_SETUP"
    ):
        if channel == "page":
            url = urlsplit(query)
            alternate = "site:" + url.hostname + " " + url.path.replace("/", " ")
        else:
            alternate = "site:github.com " + re.sub(r"\b(?:in|user|org|language):", " ", query)
        other = primary("web", alternate)
        other["fallbackFrom"] = {k: result[k] for k in ("source", "error", "retryAfterSeconds", "fallbackError") if k in result}
        other["indexOnly"] = True
        result = other
    seen = set()
    rows = []
    for row in result["items"]:
        key = row.get("url")
        if key and key in seen:
            continue
        seen.add(key)
        if not detail:
            row["text"] = " ".join((row.get("text") or "").split())[:160]
        rows.append(row)
    result["items"] = rows
    result["status"] = "error" if result.get("error") else "ok" if rows else "empty"
    return result


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) < 3 or set(sys.argv[3:]) - {"--public-index", "--detail"} or sys.argv[1] not in ("github", "web", "repo", "page") or sys.argv[2].startswith("-"):
        raise SystemExit("public_reach.py github|web|repo|page QUERY [--public-index] [--detail]")
    try:
        out = search(*sys.argv[1:3], public_index="--public-index" in sys.argv[3:], detail="--detail" in sys.argv[3:])
    except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as exc:
        code = str(exc) if str(exc) in ("PUBLIC_HTTPS_ONLY", "INVALID_CA_PATH", "UNSUPPORTED_PROXY", "SET_HTTP_CONNECT_PROXY") else type(exc).__name__
        out = dict(source="Agent-Reach", error=code, status="error", items=[])
    print(json.dumps(out, ensure_ascii=False))
    sys.exit(0 if out.get("status") in ("ok","empty") else 1)
