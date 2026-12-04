# Receives the collector's lines from https://wfirma.pl on loopback and writes them to a file; replies with counts only.
# Usage: uv run python -I tools/wfirma-faktury/odbior.py OUT_DIR   (listens on 127.0.0.1:8799 only)
# The collector posts its lines here with window.__fkOpts.odbior = "http://127.0.0.1:8799/zapisz" when the browser
# cannot save a download. Files land in OUT_DIR (keep it outside the repo; delete after wczytaj.py).
import http.server, sys, os, datetime
OUT = sys.argv[1]
class H(http.server.BaseHTTPRequestHandler):
    def cors(self):
        o = self.headers.get('Origin', '')
        if o == 'https://wfirma.pl':
            self.send_header('Access-Control-Allow-Origin', o)
            self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
    def do_GET(self):
        page = b"""<!doctype html><meta charset=utf-8><title>odbior</title><p id=s>czekam</p><script>
let n=0;window.addEventListener("message",async e=>{if(e.origin!=="https://wfirma.pl"||typeof e.data!=="string")return;
const r=await fetch("/zapisz",{method:"POST",headers:{"Content-Type":"text/plain"},body:e.data});const t=await r.text();n++;document.getElementById("s").textContent=t;
e.source.postMessage("zapisano: "+t,"https://wfirma.pl");});
if(window.opener)window.opener.postMessage("gotowy","https://wfirma.pl");</script>"""
        self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8"); self.end_headers(); self.wfile.write(page)
    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.end_headers()
    def do_POST(self):
        if self.path != '/zapisz' or self.headers.get('Origin') not in ('http://127.0.0.1:8799', 'https://wfirma.pl', 'null', None):
            self.send_response(403); self.end_headers(); return
        n = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(n)
        if self.headers.get('Content-Type', '').startswith('text/plain') and body.startswith(b'd='): body = body[2:]
        body = body.replace(b'\r\n', b'\n')
        name = os.path.join(OUT, 'wfirma-faktury-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S') + '.txt')
        with open(name, 'wb') as f: f.write(body)
        self.send_response(200); self.cors(); self.send_header('Content-Type', 'text/html; charset=utf-8'); self.end_headers()
        self.wfile.write(('<!doctype html><title>zapisano</title><p id=w>ok %d lines</p>' % body.count(b'\n')).encode())
        print('saved', name, len(body), flush=True)
    def log_message(self, *a): pass
http.server.HTTPServer(('127.0.0.1', 8799), H).serve_forever()
