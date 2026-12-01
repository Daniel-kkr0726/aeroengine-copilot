# D 模块接口规格（v1）—— 供 Codex / Claude 生成代码时严格遵守

> 目标文件：`demo/assets/tools.js`、`demo/assets/teaching_script.js`、`demo/assets/kb.js`
> 运行环境：**纯浏览器、无 ES Module、无打包、file:// 直接打开**。全部用 IIFE + `window.*` 暴露。
> 禁止：`eval` / `new Function` / 外部 CDN / 网络请求（离线模式必须零依赖）。

## 0. 现有系统事实（不要改，只调用）

- 5 个部件键：`fan`(风扇)、`lpc`(低压压气机)、`combustor`(燃烧室)、`hpt`(高压涡轮)、`nozzle`(尾喷管)
- 仿真入口：`window.AERO_SIM.runSimulation({n1,h,ma,t4,model,fault,severity})`
  - `n1` 20–100（%），`h` 0–11000（m），`ma` 0–0.85，`t4` 1600–1950（K）
  - `model`: `'surrogate'`（默认）| `'cycle'`
  - `fault`: `false` | `'bird_strike'`
  - `severity`: 0–1
  - 返回：`{ F, sfc, egt, smHpc, smFan, t4, opr, fpr, bpr, mf, model, fault, ... }`
    - F 推力 kN；sfc kg/(kN·h)；egt °C；smHpc/smFan 喘振裕度 %；mf 燃油流量 kg/s
- 现有 UI 回调（app.js 内部函数，D 只通过 `window.AERO_TOOLS` 的「动作层」间接调用，不直接碰 DOM）：
  - `highlight(key)`、`clearHighlight()`、`setState(patch)`、`applyPreset(name)`（idle/cruise/takeoff/reset/bird）

## 1. `demo/assets/tools.js` —— 白名单工具层

IIFE，暴露 `window.AERO_TOOLS`，至少包含：

```js
window.AERO_TOOLS = {
  SPECS,            // 9 个工具的参数 schema（名称/类型/范围/enum）
  call(name, args)  // 唯一入口：校验 → 执行 → 返回 {ok, name, args, result|reason}
  validate(name, args) // 纯校验，返回 {ok:true,args} 或 {ok:false,reason}
  register(action)  // 注入动作层：{highlight, clearHighlight, setState, applyPreset, runSimulation, solve}
  list()            // 返回工具名数组
};
```

9 个工具（名字必须完全一致）：

| 工具 | 参数 | 作用 |
|---|---|---|
| `highlight_part` | `{part: 'fan'\|'lpc'\|'combustor'\|'hpt'\|'nozzle'}` | 高亮部件 |
| `set_cutaway` | `{enabled: bool, position?: 0..1}` | 开/关剖切并设位置 |
| `set_camera` | `{preset: 'overview'\|'fan'\|'compressor'\|'combustor'\|'nozzle'\|'cutaway'}` | 切机位 |
| `set_condition` | `{n1?, h?, ma?, t4?, preset?}` 至少给一个；`preset` ∈ idle/cruise/takeoff/reset | 改工况 |
| `run_simulation` | `{}` | 用当前状态跑一次仿真，返回 5 个指标 |
| `inject_fault` | `{fault: 'bird_strike'\|'fan_damage', severity?: 0..1}` | 注入故障 |
| `explain` | `{topic: 'thrust'\|'sfc'\|'egt'\|'surge'\|'turbofan_cycle'\|'bird_strike'}` | 取一条解释（来自 kb） |
| `start_step` | `{index: 0..4}` | 跳到教学分镜第 N 步 |
| `quiz` | `{id?: string}` | 取一道小测验 |

校验规则（**非法 100% 拦截**，返回 `{ok:false, reason:'...'}`，绝不抛异常）：
- 未知工具名 → 拒绝；多余参数 → 拒绝（严格白名单）
- 数值范围：n1 20–100、h 0–11000、ma 0–0.85、t4 1600–1950、severity 0–1、position 0–1
- `set_condition` 一个参数都没给 → 拒绝
- 类型不对（字符串 "85" 也拒绝，必须是 number）→ 拒绝
- 每次调用记录到 `window.AERO_TOOLS.log`（最多 200 条，`{t,name,args,ok,reason}`）

## 2. `demo/assets/teaching_script.js` —— 5 步分镜

暴露 `window.AERO_SCRIPT = { steps: [...] }`，每步：

```js
{ index: 0, part: 'fan', title: '风扇：推力的第一站', camera: 'fan',
  text: '一句到两句讲解，≤80 字', call: 'highlight_part', args: {part:'fan'} }
```

要求：覆盖 fan → lpc → combustor → hpt → nozzle 五步；每步 `text` 必须**不出现未经验证的具体数字**（数字留给仿真结果）。

## 3. `demo/assets/kb.js` —— 教学语料

暴露 `window.AERO_KB = { entries: [...], quiz: [...] }`。每条：

```js
{ id: 'thrust', title: '推力从哪来', tags: ['推力','thrust'], body: '60–160 字，中文，讲清因果',
  source: { name: 'NASA Glenn Beginner\'s Guide to Aeronautics', url: 'https://www.grc.nasa.gov/www/k-12/airplane/' } }
```

- **20–30 条**；覆盖：原理（进气道/风扇/压气机/燃烧室/涡轮/喷管/推力/SFC/EGT/喘振裕度/涵道比/总压比）、故障（鸟击/FOD/叶片损伤/超温/喘振）、规章（CCAR-33 相关条款的**定性描述**，不抄条文，引用给链接）、数据边界
- **来源只允许**：NASA Glenn、CCAR-33（民航局官网）、NTSB 公开报告。**不带页码/条款号**，除非 100% 确定；宁可写「CCAR-33 部 第 33.27 条（涡轮发动机超温试验）」
- `quiz`：**≥3 道**，每题 `{id, q, options:[...], answer:index, explain}`；至少 1 道「调出目标推力且 EGT ≤ 950°C」的实操判分题

## 4. 交付物验收（D 自己跑）

- `node --check` 三个文件都过
- `demo/tests/eval.mjs`：10 题（原理 4、故障 3、条款 2、越界 1），离线路由跑出「对/部分对/该拒答」统计
- 非法参数测试：`set_condition({})`、`highlight_part({part:'wing'})`、`run_simulation({x:1})` 全部被拒

## 5. 风格约束

- 注释用中文；变量名英文；不写 ES6 module 语法
- 不用 `?.` / `??` 之外的新语法（目标 Edge/Chrome 现版本没问题，但 file:// 下必须能跑）
- 所有中文用简体
