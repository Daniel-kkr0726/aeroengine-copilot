"""航发智擎 · D 模块在线 LLM 本地代理（llm_proxy.py）

用途：把浏览器里的提问转发给 DeepSeek / Qwen 的 OpenAI 兼容接口，让模型用
真 function calling 返回工具调用；网络慢或 Key 缺失时 3 秒内返回 504，
前端自动回落到 assets/router.js 的离线路由。

启动：
    set DEEPSEEK_API_KEY=sk-xxx
    python demo/tools/llm_proxy.py          # 默认 127.0.0.1:8787

接口：
    POST /ask  {"question": "...", "state": {"n1":85,...}}
      -> {"ok":true,"content":"...","tool_calls":[{"name":"highlight_part","args":{...}}]}
      -> {"ok":false,"fallback":true,"reason":"..."}   (前端据此回落离线)

只用标准库，不装任何依赖。Key 只从环境变量读，绝不写进文件。
"""

import json
import os
import sys
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

UPSTREAM = os.environ.get("LLM_BASE_URL", "https://api.deepseek.com/v1").rstrip("/")
MODEL = os.environ.get("LLM_MODEL", "deepseek-chat")
API_KEY = os.environ.get("DEEPSEEK_API_KEY", "")
TIMEOUT = 3.0
PORT = int(os.environ.get("LLM_PROXY_PORT", "8787"))

SYSTEM = (
    "你是航发智擎的演示助手。规则："
    "1) 数值只能来自用户消息里给出的 state 或仿真结果，绝不自己编数字；"
    "2) 想动画面就调用工具，参数必须符合 schema；"
    "3) 回答用简体中文，2-4 句，末尾用【依据：资料名】标出处；"
    "4) 不确定就说不确定，并建议改问推力/EGT/喘振裕度/鸟击。"
)

# 与 assets/tools.js 的 SPECS 一一对应（OpenAI tools 格式）
TOOLS = [
    ("highlight_part", "高亮一个发动机部件", {"part": {"type": "string", "enum": ["fan", "lpc", "combustor", "hpt", "nozzle"]}}, ["part"]),
    ("set_cutaway", "开关剖切视图", {"enabled": {"type": "boolean"}, "position": {"type": "number", "minimum": 0, "maximum": 1}}, ["enabled"]),
    ("set_camera", "切换相机机位", {"preset": {"type": "string", "enum": ["overview", "fan", "compressor", "combustor", "nozzle", "cutaway"]}}, ["preset"]),
    ("set_condition", "设置工况（10 维自由量，越界自动限幅）", {
        "n1": {"type": "number", "minimum": 20, "maximum": 100},
        "h": {"type": "number", "minimum": 0, "maximum": 11000},
        "ma": {"type": "number", "minimum": 0, "maximum": 0.85},
        "t4": {"type": "number", "minimum": 1600, "maximum": 1950},
        "deltaISA": {"type": "number", "minimum": -20, "maximum": 30},
        "bprScale": {"type": "number", "minimum": 0.6, "maximum": 1.5},
        "etaFan": {"type": "number", "minimum": 0.75, "maximum": 1.05},
        "etaComp": {"type": "number", "minimum": 0.75, "maximum": 1.05},
        "etaTurb": {"type": "number", "minimum": 0.75, "maximum": 1.05},
        "preset": {"type": "string", "enum": ["idle", "cruise", "takeoff", "reset"]},
    }, []),
    ("adjust_engine_and_simulate", "按相对增量调整并返回 before/after/diff（接“马力大一点”“稍微热一点”）", {
        "deltaN1": {"type": "number", "minimum": -80, "maximum": 80},
        "deltaH": {"type": "number", "minimum": -11000, "maximum": 11000},
        "deltaMa": {"type": "number", "minimum": -0.85, "maximum": 0.85},
        "deltaT4": {"type": "number", "minimum": -350, "maximum": 350},
        "deltaISA_inc": {"type": "number", "minimum": -50, "maximum": 50},
        "deltaBprScale": {"type": "number", "minimum": -0.9, "maximum": 0.9},
        "deltaEtaFan": {"type": "number", "minimum": -0.3, "maximum": 0.3},
        "deltaEtaComp": {"type": "number", "minimum": -0.3, "maximum": 0.3},
        "deltaEtaTurb": {"type": "number", "minimum": -0.3, "maximum": 0.3},
    }, []),
    ("analyze_sensitivity", "灵敏度与安全余量（接“还能再加吗”“离超温还差多少”）", {
        "param": {"type": "string", "enum": ["n1", "h", "ma", "t4", "deltaISA", "bprScale", "etaFan", "etaComp", "etaTurb", "severity"]},
        "step": {"type": "number"},
    }, ["param"]),
    ("run_simulation", "按当前状态跑一次仿真", {}, []),
    ("inject_fault", "注入故障", {"fault": {"type": "string", "enum": ["bird_strike", "fan_damage"]}, "severity": {"type": "number", "minimum": 0, "maximum": 1}}, ["fault"]),
    ("explain", "取一条知识库解释", {"topic": {"type": "string", "enum": ["thrust", "sfc", "egt", "surge", "turbofan_cycle", "bird_strike"]}}, ["topic"]),
    ("start_step", "跳到教学分镜第 N 步", {"index": {"type": "integer", "minimum": 0, "maximum": 4}}, ["index"]),
    ("quiz", "取一道小测验", {"id": {"type": "string"}}, []),
]


def tool_schema(name, desc, props, required):
    return {"type": "function", "function": {"name": name, "description": desc,
                                             "parameters": {"type": "object", "properties": props, "required": required}}}


def ask_upstream(question, state):
    body = {
        "model": MODEL,
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": "当前状态：%s\n问题：%s" % (json.dumps(state, ensure_ascii=False), question)},
        ],
        "tools": [tool_schema(*t) for t in TOOLS],
        "tool_choice": "auto",
    }
    req = urllib.request.Request(
        UPSTREAM + "/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + API_KEY},
    )
    with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    msg = data["choices"][0]["message"]
    calls = []
    for c in msg.get("tool_calls") or []:
        fn = c.get("function", {})
        calls.append({"name": fn.get("name"), "args": json.loads(fn.get("arguments") or "{}")})
    return {"ok": True, "content": msg.get("content") or "", "tool_calls": calls}


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, payload):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        self._send(200, {"ok": True, "service": "aero-copilot-llm-proxy", "model": MODEL,
                         "key_set": bool(API_KEY), "timeout_s": TIMEOUT})

    def do_POST(self):
        if self.path != "/ask":
            self._send(404, {"ok": False, "reason": "not found"})
            return
        try:
            n = int(self.headers.get("Content-Length") or 0)
            req = json.loads(self.rfile.read(n).decode("utf-8") or "{}")
        except Exception as exc:  # noqa: BLE001
            self._send(400, {"ok": False, "reason": "bad json: %s" % exc})
            return
        if not API_KEY:
            self._send(503, {"ok": False, "fallback": True, "reason": "未设置 DEEPSEEK_API_KEY"})
            return
        try:
            self._send(200, ask_upstream(req.get("question", ""), req.get("state") or {}))
        except Exception as exc:  # noqa: BLE001
            self._send(504, {"ok": False, "fallback": True, "reason": "上游超时或失败：%s" % exc})


if __name__ == "__main__":
    if not API_KEY:
        print("[!] 未设置 DEEPSEEK_API_KEY，在线模式会直接回落离线", file=sys.stderr)
    print("LLM 代理已启动：http://127.0.0.1:%d  (model=%s)" % (PORT, MODEL))
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
