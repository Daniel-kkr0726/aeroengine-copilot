"""生成《航发智擎》12 天冲刺看板（xlsx）。"""

import math
from datetime import date

from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation

OUT = r"D:\NUAA\航发智擎\任务看板.xlsx"

NAVY = "1F3864"
BLUE = "2F5597"
LIGHT = "D9E2F3"
PALE = "EEF3FA"
GREY = "F2F2F2"
WHITE = "FFFFFF"

thin = Side(style="thin", color="BFBFBF")
BORDER = Border(left=thin, right=thin, top=thin, bottom=thin)

TITLE_FONT = Font(name="微软雅黑", size=16, bold=True, color=WHITE)
SUB_FONT = Font(name="微软雅黑", size=10, color="D9E2F3")
SECTION_FONT = Font(name="微软雅黑", size=12, bold=True, color=NAVY)
HEAD_FONT = Font(name="微软雅黑", size=10, bold=True, color=WHITE)
BODY_FONT = Font(name="微软雅黑", size=10)
SMALL_FONT = Font(name="微软雅黑", size=9, color="595959")

WRAP_TOP = Alignment(wrap_text=True, vertical="top", horizontal="left")
CENTER = Alignment(wrap_text=True, vertical="center", horizontal="center")

STATUS_OPTIONS = "未开始,进行中,已完成,阻塞,已取消"


def title_block(ws, title, subtitle, ncols):
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=ncols)
    c = ws.cell(row=1, column=1, value=title)
    c.font = TITLE_FONT
    c.fill = PatternFill("solid", fgColor=NAVY)
    c.alignment = Alignment(vertical="center", horizontal="left", indent=1)
    ws.row_dimensions[1].height = 34

    ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=ncols)
    c = ws.cell(row=2, column=1, value=subtitle)
    c.font = SUB_FONT
    c.fill = PatternFill("solid", fgColor=BLUE)
    c.alignment = Alignment(vertical="center", horizontal="left", indent=1)
    ws.row_dimensions[2].height = 20


def section(ws, row, text, ncols):
    ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=ncols)
    c = ws.cell(row=row, column=1, value=text)
    c.font = SECTION_FONT
    c.fill = PatternFill("solid", fgColor=LIGHT)
    c.alignment = Alignment(vertical="center", horizontal="left", indent=1)
    ws.row_dimensions[row].height = 24


def header_row(ws, row, headers):
    for i, h in enumerate(headers, start=1):
        c = ws.cell(row=row, column=i, value=h)
        c.font = HEAD_FONT
        c.fill = PatternFill("solid", fgColor=BLUE)
        c.alignment = CENTER
        c.border = BORDER
    ws.row_dimensions[row].height = 26


def body_rows(ws, start_row, rows, widths, center_cols=(), date_cols=(), height_base=24):
    for r, values in enumerate(rows, start=start_row):
        max_lines = 1
        for i, v in enumerate(values, start=1):
            c = ws.cell(row=r, column=i, value=v)
            c.font = BODY_FONT
            c.border = BORDER
            if i in center_cols:
                c.alignment = CENTER
            else:
                c.alignment = WRAP_TOP
            if i in date_cols and isinstance(v, date):
                c.number_format = "yyyy-mm-dd"
            if isinstance(v, str) and i - 1 < len(widths):
                w = max(widths[i - 1], 8)
                chars = sum(2 if ord(ch) > 127 else 1 for ch in v)
                max_lines = max(max_lines, math.ceil(chars / (w * 0.95)))
        ws.row_dimensions[r].height = min(max(height_base, max_lines * 16 + 6), 108)


def add_status_validation(ws, col_letter, first_row, last_row):
    dv = DataValidation(type="list", formula1=f'"{STATUS_OPTIONS}"', allow_blank=True)
    dv.error = "请选择：未开始 / 进行中 / 已完成 / 阻塞 / 已取消"
    dv.errorTitle = "状态取值"
    ws.add_data_validation(dv)
    dv.add(f"{col_letter}{first_row}:{col_letter}{last_row}")


def add_status_colors(ws, col_letter, first_row, last_row):
    rng = f"{col_letter}{first_row}:{col_letter}{last_row}"
    ws.conditional_formatting.add(
        rng, FormulaRule(formula=[f'{col_letter}{first_row}="已完成"'], fill=PatternFill("solid", fgColor="C6EFCE"))
    )
    ws.conditional_formatting.add(
        rng, FormulaRule(formula=[f'{col_letter}{first_row}="进行中"'], fill=PatternFill("solid", fgColor="FFEB9C"))
    )
    ws.conditional_formatting.add(
        rng, FormulaRule(formula=[f'{col_letter}{first_row}="阻塞"'], fill=PatternFill("solid", fgColor="FFC7CE"))
    )


wb = Workbook()

# ---------------------------------------------------------------- 总览
ws = wb.active
ws.title = "总览"
ws.sheet_properties.tabColor = NAVY
widths = [14, 18, 12, 46, 38, 10, 10, 18]
for i, w in enumerate(widths, start=1):
    ws.column_dimensions[chr(64 + i)].width = w

title_block(ws, "航发智擎 · 12 天冲刺看板", "版本 v0.4 ｜ 2026-11-30 方向调整（教学演示版）｜ 5 人 ｜ 12-10 提交截止 ｜ 赛道一「智汇创想」", 8)

section(ws, 4, "项目信息", 8)
info = [
    ("比赛", "华泰证券杯·南航第二届人工智能创新应用大赛"),
    ("赛道", "一「智汇创想」开放创意专项赛（AI+本专业交叉 / 课程实验延伸）"),
    ("作品名", "航发智擎（AeroEngine Copilot）——AI 代理模型驱动的涡扇发动机设计分析与故障诊断平台"),
    ("一句话", "改一个参数，毫秒级看到结果；问一句，发动机就动给你看。"),
    ("团队", "5 名大一：队长/产品、前端/3D、仿真/数据、知识库/LLM、文档/视频/测试"),
    ("启动 / 提交", "2026-11-28 → 2026-12-10（12-09 提前提交）"),
    ("文档目录", r"D:\NUAA\航发智擎（README + 00—08，共 10 个文件）"),
    ("三条底线", "只用公开资料；不交付自己讲不清的东西；演示断网也能跑。"),
]
for r, (k, v) in enumerate(info, start=5):
    a = ws.cell(row=r, column=1, value=k)
    a.font = Font(name="微软雅黑", size=10, bold=True, color=NAVY)
    a.fill = PatternFill("solid", fgColor=PALE)
    a.alignment = Alignment(vertical="center", horizontal="center")
    a.border = BORDER
    ws.merge_cells(start_row=r, start_column=2, end_row=r, end_column=8)
    b = ws.cell(row=r, column=2, value=v)
    b.font = BODY_FONT
    b.alignment = WRAP_TOP
    b.border = BORDER
    ws.row_dimensions[r].height = 22 if not isinstance(v, str) else min(46, 16 + 15 * math.ceil(len(v) / 60))

section(ws, 14, "里程碑（M0—M5）", 8)
header_row(ws, 15, ["编号", "名称", "日期", "交付物", "验收标准", "负责人", "状态", "备注"])
miles = [
    ("M0", "报名确认与分工", date(2026, 11, 29), "报名回执、5 人角色、仓库、看板", "回执已存档；每人知道今天做什么", "队长", "进行中", "报名已完成"),
    ("M1", "导师评审版", date(2026, 12, 7), "v0.1：3D + 4 曲线 + 代理模型 + 10 问答 + 鸟击", "导师面前 5 分钟不冷场；断网能跑", "队长", "未开始", "评审后 24h 出整改表"),
    ("M2", "提交包完成", date(2026, 12, 9), "作品 + 5—8 页说明 + 2 分钟视频 + 备份", "按 04/06 清单逐项打勾；两人交叉校对", "全队", "未开始", "12-08 功能冻结"),
    ("M3", "提交截止", date(2026, 12, 10), "提交回执截图", "12-09 已提交，留 1 天缓冲", "队长", "未开始", "备份 U 盘+网盘"),
    ("M4", "决赛材料就绪", date(2026, 12, 14), "PPT 8—10 页 + 5 分钟讲稿 + 演示脚本", "计时彩排 2 次，每次 ≤5 分钟", "全队", "未开始", "仅在入围后"),
    ("M5", "决赛答辩", date(2026, 12, 15), "现场路演 + 答辩", "设备/备份/问答准备齐全", "队长", "未开始", "12-15—12-20"),
]
body_rows(ws, 16, miles, widths, center_cols=(1, 3, 6, 7), date_cols=(3,))
add_status_validation(ws, "G", 16, 21)
add_status_colors(ws, "G", 16, 21)
ws.freeze_panes = "A16"
ws.auto_filter.ref = "A15:H21"

# ---------------------------------------------------------------- 冲刺计划
ws = wb.create_sheet("冲刺计划")
ws.sheet_properties.tabColor = BLUE
widths = [10, 18, 14, 42, 32, 40, 10, 22]
for i, w in enumerate(widths, start=1):
    ws.column_dimensions[chr(64 + i)].width = w

title_block(ws, "12 天任务分解", "每日 21:30 站会 ｜ 12-06 彩排 ｜ 12-08 功能冻结 ｜ 12-09 提交", 8)
section(ws, 4, "任务清单（按阶段 × 角色）", 8)
header_row(ws, 5, ["阶段", "日期", "角色", "任务", "产出", "完成标准", "状态", "备注"])

phases = [
    ("D0-D1", "11-28 ~ 11-29", [
        ("队长", "报名回执归档：确认赛道一与提交入口；回执/群公告发群", "回执截图", "回执已存档；12-10 前可提交", "今天必须完成"),
        ("队长", "请庄老师做指导教师；发一页纸；约 12-07 评审", "导师同意", "导师回复时间", ""),
        ("全队", "30 分钟会：读 01；认领角色；确认 12-10 截止", "角色确认", "5 人在群里回复", ""),
        ("前端/3D", "建 Git 仓库；Vite + React + Three.js 骨架；AGENTS.md", "能跑 hello world", "10 分钟内新电脑可启动", ""),
        ("仿真/数据", "Python 环境；0D 循环骨架；先跑通设计点", "设计点一组数", "OPR/BPR/T4 合理", "卡住就转 L0"),
        ("知识库/LLM", "建资料目录；抓 20 页公开资料；登记 sources.md", "20 页 + 来源表", "每条有 URL/许可", "只用 NASA/CCAR/NTSB"),
        ("文档/测试", "共享文档、素材库、测试表模板、录屏工具", "三个模板", "队友能直接填", ""),
    ]),
    ("D2-D5", "11-30 ~ 12-03", [
        ("前端/3D", "3D：5 个部件几何体 + 剖切 + 点击高亮 + 相机预设", "可交互场景", "5 个部件高亮正确；剖切可拖", "只用基础几何体"),
        ("前端/3D", "前端：三滑杆（N1/H/Ma）+ 4 条曲线占位", "滑杆联动页面", "拖动时曲线 100ms 内更新", "先假数据"),
        ("仿真/数据", "0D 循环：设计点 → 慢车/巡航/起飞三点收敛", "三点结果", "趋势方向正确", "不追过渡态"),
        ("仿真/数据", "LHS 采样 5000 组；存 dataset.csv", "数据集", "字段完整、无 NaN", ""),
        ("知识库/LLM", "切块 + 向量化 + 检索；接 LLM；10 问答", "索引 + 测试记录", "10 问 ≥7 对，有引用", "每条引用可回溯"),
        ("文档/测试", "作品说明框架（创意/思路/实现/AI 使用）；录屏", "说明初稿 3 页", "队长能直接改", ""),
    ]),
    ("D6-D8", "12-04 ~ 12-06", [
        ("仿真/数据", "训练 MLP（5→64×3→5）；导出 ONNX；误差报告", "模型 + 报告", "留出集误差 <2%；推理 <20ms", "卡住 12-05 转 L0"),
        ("前端/3D", "接 ONNX；曲线切代理输出；显示循环 vs 代理耗时", "前端接推理", "曲线真实、可切换", ""),
        ("前端/知识库", "鸟击剧本：inject_fault → 3D 高亮 + 参数漂移 + 回答", "一条龙脚本", "连续 3 次成功", "方向错=致命"),
        ("知识库/LLM", "拒答策略；数字只从 run_simulation 取；工具调用", "工具层 + 记录", "超纲问题会拒答", ""),
        ("文档/测试", "2 分钟视频脚本 + 粗剪；说明补到 5 页", "脚本 + 粗剪", "画面与脚本对得上", ""),
        ("全队", "12-06 晚彩排：从零启动，走 5 分钟；列 P0 问题", "问题清单", "每人知道自己 12-07 做什么", ""),
    ]),
    ("D9", "12-07", [
        ("队长", "上午修 P0；下午导师评审 v0.1；晚上出整改表", "评审记录 + 整改表", "每条意见有改/不改+理由", "24h 内"),
    ]),
    ("D10-D11", "12-08 ~ 12-09", [
        ("全队", "12-08 功能冻结：只修 bug；录 2 分钟视频；说明定稿；离线包", "冻结版 + 视频 + 说明", "断网可跑；视频手机可看清", "不再加功能"),
        ("队长", "12-09 两人交叉校对 + 提交预演 + 当天提交", "提交回执", "回执截图；备份完成", "提前 1 天"),
        ("文档/测试", "材料命名/打包/备份（U 盘+网盘）", "提交包", "按清单逐项打勾", ""),
    ]),
    ("D12-D14", "12-11 ~ 12-14", [
        ("队长", "决赛 PPT 8—10 页；5 分钟讲稿；预测 10 问", "PPT + 讲稿", "每页一个观点", "仅入围后"),
        ("全队", "现场演示彩排 2 次（含断网/API 超时/点错）", "彩排记录", "5 分钟内讲完", ""),
        ("队长", "设备/转接头/备用机/翻页笔", "设备清单", "提前 1 天检查", ""),
    ]),
]

row = 6
phase_ranges = {}
for ph, span, tasks in phases:
    start = row
    for role, task, out, std, note in tasks:
        ws.cell(row=row, column=1, value=ph).alignment = CENTER
        ws.cell(row=row, column=2, value=span).alignment = CENTER
        ws.cell(row=row, column=3, value=role).alignment = CENTER
        ws.cell(row=row, column=4, value=task)
        ws.cell(row=row, column=5, value=out)
        ws.cell(row=row, column=6, value=std)
        ws.cell(row=row, column=7, value="未开始")
        ws.cell(row=row, column=8, value=note)
        for col in range(1, 9):
            c = ws.cell(row=row, column=col)
            c.font = BODY_FONT
            c.border = BORDER
            if col in (1, 2, 3, 7):
                c.alignment = CENTER
            else:
                c.alignment = WRAP_TOP
        max_lines = 1
        for idx, txt in ((4, task), (5, out), (6, std), (8, note)):
            if isinstance(txt, str):
                chars = sum(2 if ord(ch) > 127 else 1 for ch in txt)
                max_lines = max(max_lines, math.ceil(chars / (widths[idx - 1] * 1.15)))
        ws.row_dimensions[row].height = min(max(28, max_lines * 15 + 8), 96)
        row += 1
    phase_ranges[ph] = (start, row - 1)

add_status_validation(ws, "G", 6, row - 1)
add_status_colors(ws, "G", 6, row - 1)
ws.freeze_panes = "D6"
ws.auto_filter.ref = f"A5:H{row - 1}"

for i, (ph, (s, e)) in enumerate(phase_ranges.items()):
    if i % 2 == 1:
        for r in range(s, e + 1):
            for col in range(1, 9):
                ws.cell(row=r, column=col).fill = PatternFill("solid", fgColor=GREY)

# ---------------------------------------------------------------- 分工
ws = wb.create_sheet("分工")
ws.sheet_properties.tabColor = "70AD47"
widths = [16, 12, 40, 34, 10, 40]
for i, w in enumerate(widths, start=1):
    ws.column_dimensions[chr(64 + i)].width = w

title_block(ws, "角色与责任（RACI）", "每项只有一个 R ｜ 每人配一个 AI 助手 ｜ 看不懂的代码不许进 main", 6)
section(ws, 4, "角色卡", 6)
header_row(ws, 5, ["角色", "姓名", "主责", "关键交付", "备份", "12 天重点"])
roles = [
    ("队长/产品/答辩", "待填", "报名、需求边界、演示剧本、进度风险、对外沟通、答辩主讲",
     "报名回执、一页纸、演示脚本、提交、PPT 主线", "文档", "回执归档；约导师；12-09 提交"),
    ("前端/3D", "待填", "Three.js 场景、高亮、剖切、相机、UI、曲线、ONNX 接入",
     "可交互发动机；曲线；离线包；≥30FPS", "队长", "5 部件 + 滑杆 + 接代理模型"),
    ("仿真/数据", "待填", "0D 循环、L0 查表、采样、MLP 训练、指标、/sim 接口",
     "循环、dataset、ONNX、误差报告", "知识库", "三点收敛 + 5000 采样 + 训练"),
    ("知识库/LLM", "待填", "资料登记、切块、检索、提示词、工具调用、拒答",
     "20 页知识库、10 问答、工具层", "文档", "10 问 8 对 + 鸟击回答"),
    ("文档/视频/测试", "待填", "作品说明、PPT、2 分钟视频、测试、素材库、提交清单",
     "5—8 页说明、视频、PPT、测试记录", "队长", "说明 + 视频 + 校对"),
]
body_rows(ws, 6, roles, widths, center_cols=(1, 2, 5))

section(ws, 12, "协作节奏", 6)
header_row(ws, 13, ["频率", "形式", "时长", "内容", "", ""])
cadence = [
    ("每日 21:30", "群里文字站会", "5 分钟", "今天交了什么 / 卡在哪（两句话）", "", ""),
    ("12-06 20:00", "线上彩排（开着产品）", "45 分钟", "从零启动演示 → 列 P0 → 定 12-07 分工", "", ""),
    ("12-08", "功能冻结会", "15 分钟", "只列 bug，不再加功能", "", ""),
    ("12-07", "导师评审", "30 分钟", "报名、切题、数据边界、循环模型", "", ""),
]
body_rows(ws, 14, cadence, widths)

# ---------------------------------------------------------------- 风险
ws = wb.create_sheet("风险")
ws.sheet_properties.tabColor = "C00000"
widths = [6, 40, 8, 8, 8, 46, 10, 10]
for i, w in enumerate(widths, start=1):
    ws.column_dimensions[chr(64 + i)].width = w

title_block(ws, "风险登记表", "每天站会更新 ｜ 概率/影响：高/中/低 ｜ 关闭的风险保留记录", 8)
header_row(ws, 4, ["ID", "风险", "概率", "影响", "等级", "应对", "负责人", "状态"])
risks = [
    ("R1", "报名状态未确认/回执丢失", "低", "高", "黄", "报名已完成；把回执与群公告存档发群；12-01 前确认提交入口", "队长", "监控中"),
    ("R2", "12 天做不完“代理模型+3D+问答”", "高", "高", "红", "按 04 砍功能；12-08 冻结；L0 兜底；不追求完整四剧本", "队长", "监控中"),
    ("R3", "循环模型不收敛，卡住", "中", "高", "红", "11-30 并行做 L0；12-04 无进展立即转 L0；请研究生答疑", "仿真", "监控中"),
    ("R4", "被评委看成“普通交互课件”，AI 含量被质疑", "中", "高", "红", "保住大模型 Controller 调工具 + 代理模型实时计算；离线/在线双模式都能演示", "队长", "监控中"),
    ("R5", "agent 代码看不懂、改不动", "高", "中", "黄", "每人讲清自己模块；双人 review；禁止复制即合并", "全队", "监控中"),
    ("R6", "演示现场网络/API 故障", "中", "高", "红", "离线包 + 预生成回答 + 录屏；L0 兜底；彩排 3 次", "队长", "监控中"),
    ("R7", "误用非公开/涉密数据", "低", "极高", "红", "只用 NASA/CCAR/NTSB；页面声明；导师把关", "队长", "监控中"),
    ("R8", "考试/课程冲突导致进度落后", "中", "中", "黄", "每天 2—3 小时；任务拆半天；先砍功能不砍主线", "队长", "监控中"),
]
body_rows(ws, 5, risks, widths, center_cols=(1, 3, 4, 5, 8))
ws.freeze_panes = "A5"
ws.auto_filter.ref = "A4:H12"

for r in range(5, 13):
    c = ws.cell(row=r, column=5)
    color = {"红": "FFC7CE", "黄": "FFEB9C", "绿": "C6EFCE"}.get(c.value)
    if color:
        c.fill = PatternFill("solid", fgColor=color)

# ---------------------------------------------------------------- 交付物
ws = wb.create_sheet("交付物")
ws.sheet_properties.tabColor = "7030A0"
widths = [6, 24, 32, 14, 12, 10, 30]
for i, w in enumerate(widths, start=1):
    ws.column_dimensions[chr(64 + i)].width = w

title_block(ws, "交付物清单", "截止 12-10 ｜ 命名：NUAA_航发智擎_材料类型_v版本 ｜ 12-09 提交", 7)
header_row(ws, 4, ["#", "交付物", "规格", "负责人", "截止", "状态", "存放位置"])
deliv = [
    ("1", "报名信息", "队伍名称/成员/赛道一/指导教师", "队长", "11-29", "已完成", "报名表/微信群（已存）"),
    ("2", "可运行作品", "Web 打开即用；离线包", "前端/仿真/知识库", "12-08 冻结", "未开始", "Git 仓库/网盘"),
    ("3", "作品说明", "5—8 页：创意/思路/实现/AI 使用", "队长+文档", "12-08", "未开始", r"D:\NUAA\航发智擎"),
    ("4", "演示视频", "2 分钟 1080p 带字幕", "文档", "12-08", "未开始", "网盘"),
    ("5", "源码/仓库", "README 一键启动", "前端", "12-08", "未开始", "Git 仓库"),
    ("6", "答辩 PPT", "8—10 页 16:9", "文档+队长", "12-14", "未开始", r"D:\NUAA\航发智擎"),
    ("7", "答辩讲稿", "5 分钟逐字稿 + 分工", "队长", "12-14", "未开始", r"D:\NUAA\航发智擎"),
    ("8", "备份包", "U 盘 + 网盘各一份", "文档", "12-09", "未开始", "U 盘/网盘"),
    ("9", "提交回执", "截图 + 提交清单", "队长", "12-09", "未开始", "群/网盘"),
]
body_rows(ws, 5, deliv, widths, center_cols=(1, 4, 5, 6))
add_status_validation(ws, "F", 5, 13)
add_status_colors(ws, "F", 5, 13)
ws.freeze_panes = "A5"

# ---------------------------------------------------------------- 站会记录
ws = wb.create_sheet("站会记录")
ws.sheet_properties.tabColor = "808080"
widths = [12, 10, 40, 40, 40, 10]
for i, w in enumerate(widths, start=1):
    ws.column_dimensions[chr(64 + i)].width = w

title_block(ws, "每日站会记录（模板）", "每天 21:30 ｜ 两句话：今天交了什么 / 卡在哪 ｜ 会长同步到看板", 6)
header_row(ws, 4, ["日期", "阶段", "今天交付", "卡点/风险", "明天第一件事", "记录人"])
for r in range(5, 15):
    for col in range(1, 7):
        c = ws.cell(row=r, column=col)
        c.border = BORDER
        c.font = BODY_FONT
        c.alignment = CENTER if col in (1, 2, 6) else WRAP_TOP
    ws.row_dimensions[r].height = 36

# ---------------------------------------------------------------- 页面设置
for sheet in wb.worksheets:
    sheet.sheet_view.showGridLines = False
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = 1
    sheet.sheet_properties.pageSetUpPr.fitToPage = True

wb.save(OUT)
print("saved", OUT)
