# mitmproxy 抓包脚本：全量落盘 HTTP + WebSocket 帧到 jsonl（按 host 过滤噪音在分析端做）
# 运行: mitmdump -s evaluation/harness/mitm-capture.py -p 8080 --mode upstream:http://127.0.0.1:<本机代理端口> --set confdir=~/.mitmproxy-tabbit
import json
import time
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "evidence" / "wire" / "mitm.jsonl"
OUT.parent.mkdir(parents=True, exist_ok=True)

def _log(kind, obj):
    with open(OUT, "a", encoding="utf8") as f:
        f.write(json.dumps({"at": time.time(), "kind": kind, **obj}, ensure_ascii=False) + "\n")

class TabbitCapture:
    def request(self, flow):
        try:
            ct = flow.request.headers.get("content-type", "")
            if "json" in ct or "text" in ct or not ct:
                _log("req", {
                    "id": flow.id,
                    "method": flow.request.method,
                    "url": flow.request.pretty_url[:300],
                    "body": flow.request.get_text(strict=False)[:1000000],
                })
            else:
                _log("req", {"id": flow.id, "method": flow.request.method, "url": flow.request.pretty_url[:300]})
        except Exception:
            pass

    def response(self, flow):
        try:
            mime = flow.response.headers.get("content-type", "")
            body = None
            if "local-agent-runtime" in flow.request.pretty_url or "event-stream" in mime:
                body = flow.response.get_text(strict=False)[:1000000]
            _log("resp", {
                "id": flow.id,
                "status": flow.response.status_code,
                "url": flow.request.pretty_url[:300],
                "mime": mime[:60],
                "len": len(flow.response.content or b""),
                "body": body,
            })
        except Exception:
            pass

    def websocket_message(self, flow):
        try:
            msg = flow.messages[-1]
            _log("ws", {
                "id": flow.id,
                "url": flow.request.pretty_url[:200],
                "from_client": msg.from_client,
                "payload": msg.content.decode("utf8", "replace")[:6000],
            })
        except Exception:
            pass

addons = [TabbitCapture()]
