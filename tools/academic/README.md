# 教务演练 · 从表格到本人课表

这套工具用虚构身份和临时数据库，把「读表、规范化、识别冲突、预览、确认、按学生发布、登录后对表」拆开验证。无需登录学校系统。所有示例都在本机生成。

[回到应用](../../README.md) · [验收证据](../../docs/VALIDATION.md) · [账号与环境说明](../../docs/CLOUD.md)

## 准备

先按[安装说明](../../docs/SETUP.md)安装应用和云函数依赖。本次使用 Node.js 24、Python 3.14，以及 [requirements-supply.txt](requirements-supply.txt) 中锁定的两个小型 XLS 读写库。以下从仓库根目录开始。

Windows PowerShell

```powershell
cd tools/academic
python -m venv .venv
$env:PATH = (Resolve-Path .venv/Scripts).Path + [IO.Path]::PathSeparator + $env:PATH
$env:JY_FIXTURE_PYTHON = (Resolve-Path .venv/Scripts/python.exe).Path
$env:PYTHONUTF8 = '1'
python -m pip install -r requirements-supply.txt
```

macOS 或 Linux

```sh
cd tools/academic
python3 -m venv .venv
. .venv/bin/activate
export JY_FIXTURE_PYTHON="$VIRTUAL_ENV/bin/python"
python -m pip install -r requirements-supply.txt
```

## 七个步骤

```sh
python snapshot_demo.py
python check_academic_intake.py
python check_teaching_class_timetables.py
python check_rehearsal.py
node make_supply_fixtures.mjs
node make_supply_fixtures.mjs --check
python check_supply_fixtures.py
```

| 脚本 | 要观察的结果 |
| --- | --- |
| [snapshot_demo.py](snapshot_demo.py) | 对两份个人快照更新、重读与解绑，模拟授权和本人访问彼此独立 |
| [check_academic_intake.py](check_academic_intake.py) | 12 项，检查重复、冲突、来源、资格和交接记录 |
| [check_teaching_class_timetables.py](check_teaching_class_timetables.py) | 2,000 个虚构学生，4,000 条排课。检查按成员关系拆到个人后是否仍能对表 |
| [check_rehearsal.py](check_rehearsal.py) | 2 人组核对 4 条安排，18 人组核对 37 条。演练改密、旧会话失效、撤权和其他人不受影响 |
| [make_supply_fixtures.mjs](make_supply_fixtures.mjs) | 调用 [write_supply_fixture_xls.py](write_supply_fixture_xls.py)，写五份示例 XLS 与登记信息，重复执行会重建示例 |
| 同一生成器加 `--check` | 独立重新生成字节，与上一步的示例和登记信息比较 |
| [check_supply_fixtures.py](check_supply_fixtures.py) | 16 项，覆盖学号前导零、单双周、跳节、空地点、独立更新和原件摘要 |

输出目录 `合成供数夹具/` 已忽略。保留它专用于示例，真实资料不得放入此目录或仓库的其他位置。检查脚本使用的临时身份只对当次演练有意义。

## 读代码时从哪开始

- [读取旧式 XLS](convert_supply_xls.py)与[入库前审查](manage_academic_intake.py)处理来源和字段。表格读得出来，只说明格式能识别。
- [教学班成员关系](register_teaching_memberships.py)和[个人排课](build_teaching_class_timetables.py)负责将课程映射到正确的人。缺少成员关系时不能把班级课表直接说成某人的选课。
- [登录演练](rehearse_academic_accounts.mjs)调用工程内的[发布逻辑](../../campus/cloudfunctions/communityApi/lib/student-records.js)和[API](../../campus/cloudfunctions/communityApi/lib/api.js)，通过[临时存储](../../campus/scripts/persistent-timetable-store.mjs)将读取结果与输入逐条比对。

这套演练不带学校系统接口或真实名单。需要看学生端时回到 `campus/` 运行 `pnpm test:academic:synthetic`，浏览器准备见[安装说明](../../docs/SETUP.md)。
