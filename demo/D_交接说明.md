# D 模块交接说明（知识库 / 工具调用 / 离线路由）

> 对应《03_团队分工》任务包 4：`tools.js` + `kb.js` + 离线意图路由 + 10 题评测（+ 可选 `llm_proxy.py`）。
> **分工变更（与 main 同步后）**：分步讲解分镜由教学线维护（`assets/teaching_script.js` 的 `window.TEACHING_SCRIPT`），D 只在 `app.js` 里派生 `AERO_SCRIPT` 兼容层供工具层读取；本文件不再由 D 维护分镜文案。
> 状态：**已完成并验证**（Node + 真实浏览器都跑过），可直接并入 `demo/`。

---

## 1. 交付物

| 文件 | 作用 | 谁用 |
|---|---|---|
| `assets/tools.js` | **12 个**白名单工具 + 严格校验器 + 调用日志（含 adjust/analyze） | 前端 / 路由 / 评测 |
| `assets/teaching_script.js` | **归教学线**（`window.TEACHING_SCRIPT`，5 站分镜）；D 在 `app.js` 派生 `AERO_SCRIPT` 兼容层 | 前端的「开始讲解」/ D 的 `start_step` |
| `assets/kb.js` | 27 条教学语料（带出处，含 ΔISA / 涵道比 / 效率衰减）+ 4 道小测验 | 问答 / 讲解 / 答辩 |
| `assets/router.js` | **离线意图路由**（断网保底，不依赖任何 API） | 问答入口 |
| `tools/llm_proxy.py` | 在线模式本地代理（DeepSeek/Qwen，3 秒回落） | 可选，在线演示 |
| `tests/eval.mjs` | 10 题测试集 + 非法参数回归，输出准确率 / 引用命中率 / 拒答率 | 每天跑一次 |
| `tests/chain_test.mjs` | 在线两工具链联调（需本机 OpenAI 兼容桥） | 验证 tool_calls |
| `tests/评测记录.md` | 评测结果与复现方法 | 答辩引用 |
| `d_lab.html` | 独立演示页（不碰 B 的 app.js，双击就能看） | 自测 / 给评委看逻辑 |

**零依赖**：没有 npm 包、没有 CDN、没有 ES Module，`file://` 双击可用。

---

## 2. 接线情况（已并入 demo，可直接跑）

`index.html` 已在 `app.js` 之前加载四个脚本：

```html
<script src="assets/kb.js"></script>
<script src="assets/teaching_script.js"></script>
<script src="assets/tools.js"></script>
<script src="assets/router.js"></script>
```

`app.js` 的改动（都很小，全部集中在「8.5 D 模块接线」一节）：

- 新增 `registerTools()`：把 `highlight / clearHighlight / setState / applyPreset / solve / setCamera / getState / navigate` 注入白名单层；`getState` 保证路由读的是**界面真实状态**，不是镜像。
- `ask()` 改成优先走 `AERO_ROUTER.ask()`（文本 + 工具调用 chip + 引用），路由不可用时才回落到原 `answerFor()`。
- 新增 `setCameraPreset()` 与 `runStep()`：五步讲解会同时高亮部件、推近相机、输出讲解词；聊天区快捷键「五步讲解」逐次推进。
- 新增 `window.AERO_APP`（只读入口），方便自动化测试调用 `ask / runStep`。

### 队友/LLM 的统一入口：window.ENGINE_UI

为了让外部脚本（队友的 demo、LLM 的 tool_calls）只依赖一套稳定接口，pp.js 额外暴露：

`js
window.ENGINE_UI.highlightPart('fan')            // {ok:true, part}
window.ENGINE_UI.setCutaway(true, 0.34)          // {ok:true, enabled, position}
window.ENGINE_UI.setCamera('combustor')          // {ok:true, preset}
window.ENGINE_UI.setCondition({ n1: 90 })        // {ok:true, applied, condition}；越界自动限幅并在 clamped 里回报
window.ENGINE_UI.runSimulation()                 // {ok:true, metrics:{F,sfc,egt,smHpc,smFan,...}, ms}
window.ENGINE_UI.injectFault('bird_strike', 1)   // {ok:true, fault, severity}
window.ENGINE_UI.startStep(0) / nextStep()       // {ok:true}
window.ENGINE_UI.getState()                      // {ok:true, state}
window.ENGINE_UI.adjustEngine({deltaN1: 5})      // {ok:true, before, after, diff}（“马力大一点”）
window.ENGINE_UI.analyzeSensitivity('n1', 5)     // {ok:true, safetyMargins, responseDelta}
`

约定：**全部返回 { ok, ... }，永不抛异常**；非法参数返回 {ok:false, reason}。
自检：打开 index.html?apitest=1，控制台/DOM 里会出现 #apiout，当前 18/18 通过（含 10 维自由量、adjust/analyze、非法参数、路由）。

在线模式（可选）：`set DEEPSEEK_API_KEY=...` 后 `python demo/tools/llm_proxy.py`；返回 504 时前端本来就走离线路由，不用改代码。

---

## 3. 验证结果（可复现）

```powershell
node --check demo/assets/tools.js
node demo/tests/eval.mjs
```

实测（2026-12-01）：

- 10 题测试集：**10/10 通过**（原理 4 / 故障 3 / 条款 2 / 越界 1，越界题正确拒答）
- 非法参数拦截：**7/7**（空参数、非法部件名、多余参数、字符串冒充数字、越界 index、bool 传字符串、未知工具）
- 浏览器直跑（Edge headless + 真实 `sim.js`/`surrogate.js`）：同样 **10/10、7/7**
- 集成页实测：`index.html#bird` 打开后自动注入鸟击并提问，回答里的数字与右上读数一致（推力 75.0 → 60.0 kN，EGT 670 → 730 °C），风扇高亮、3D 正常渲染（截图 `reports/index_bird3.png`）
- 报告：`reports/d_eval_report.json`

> 说明：这 10 题是我们自己出的用例，**不等于**真实评委提问的准确率；答辩时别把「10/10」说成「100% 准确」，要说「10 题测试集 10 题通过，且拒答边界可复现」。

---

## 4. 设计要点（答辩用）

1. **数值不交给大模型**：回答里的数字全部来自 `run_simulation`，路由只负责组织语言；LLM 在线模式也一样受 9 个工具的白名单约束。
2. **非法指令 100% 拦截**：`validate()` 先于执行，多余参数、类型伪装、越界值都返回 `{ok:false}`，不抛异常、不执行。
3. **断网保底**：`router.js` 是纯规则 + 知识库，没有 Key、没有网络也能答完 10 类高频问题。
4. **可回放**：每次工具调用写进 `AERO_TOOLS.log`（最多 200 条），演示出问题能当场翻日志。

---

## 5. 已知限制（主动说，比被问出来好）

- 离线路由是**关键词规则**，换个说法可能掉到兜底拒答；这是「保底」不是「满血」。
- 知识库 27 条，覆盖演示主线（推力/EGT/喘振/鸟击/部件故障/CCAR-33），**不覆盖**整本教材。
- CCAR-33 只做定性描述，**没有逐条抄条文**；要引用具体条款必须回原文核对。
- 在线代理默认 3 秒超时，弱网下会比离线更慢——演示优先离线。

---

## 6. 下一步（W2 可选）

- [ ] 把 10 题扩到 30 题，加入「多轮追问」用例
- [ ] `kb.js` 接入 FAISS/bge 检索（02_技术方案 §2.4 的目标态）
- [ ] 在线模式补「连续触发 2 个以上工具」的剧本测试
