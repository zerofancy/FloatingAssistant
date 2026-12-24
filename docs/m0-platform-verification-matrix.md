# M0：跨平台能力验证记录与降级矩阵

> 更新日期：2026-12-24  
> 说明：遵循 `ROADMAP.md` 验收门槛——**未实测的平台不得以“跨平台”验收**。当前仅在 macOS 开发机完成构建与实机运行验证，Windows 10/11 与 Linux（X11 / Wayland）已编写平台适配代码与单元测试，实机手测状态明确标为“待实机验证”。

## 1. 平台能力与降级矩阵

| 能力项 | macOS (Quartz) | Windows 10/11 (Win32) | Linux X11 | Linux Wayland |
| --- | --- | --- | --- | --- |
| 透明无边框浮窗 (`transparent + undecorated`) | **支持**（实机已验证） | **原生适配**（待实机验证） | **支持**（依赖合成器，待实机验证） | **降级**（取决于合成器，待实机验证） |
| 窗口置顶 (`alwaysOnTop`) | **支持**（实机已验证） | **支持**（`HWND_TOPMOST`，待实机验证） | **支持**（`_NET_WM_STATE_ABOVE`，待实机验证） | **降级**（普通浮窗模式，待实机验证） |
| 拖拽不误触聊天输入 | **支持**（屏幕坐标拖动，实机已验证） | **支持**（待实机验证） | **支持**（待实机验证） | **降级**（绝对坐标定位受限，待实机验证） |
| 鼠标点穿 (Click-Through) | **降级**（macOS 实测未生效，非核心阻塞项；已修复 ObjC `BOOL` 签名保留为实验开关） | **原生适配**（JNA `WS_EX_LAYERED \| WS_EX_TRANSPARENT`，待实机验证） | **降级**（需 XFixes Input Shape，当前默认关闭） | **不支持**（显式降级为普通浮窗） |
| 不抢焦点 (No Focus Steal) | **原生适配**（收起聊天时 `focusableWindowState=false` + `hidesOnDeactivate=NO`） | **原生适配**（`WS_EX_NOACTIVATE` + `focusableWindowState`，待实机验证） | **支持**（`focusableWindowState`，待实机验证） | **降级**（由合成器决定） |
| 全屏上方 / 全桌面空间 | **原生适配（默认开启）**（`NSWindow level=25` + `CanJoinAllSpaces \| FullScreenAuxiliary`） | **降级**（`HWND_TOPMOST` 对无边框全屏有效，独占全屏可能失效） | **降级**（依赖 WM 实现） | **不支持**（显式降级） |
| 全局快捷键 (`Ctrl+Shift+P`) | **原生适配 / 降级**（JNativeHook；无“辅助功能”权限时自动降级不崩溃） | **原生适配**（JNativeHook，待实机验证） | **原生适配**（JNativeHook，待实机验证） | **不支持**（Wayland 禁止全局钩子，自动关闭） |
| 系统托盘 (Tray) | **支持**（Compose `Tray` API） | **支持**（待实机验证） | **降级**（视桌面环境 AppIndicator 支持情况） | **降级**（视桌面环境而定） |
| 系统通知 | **原生适配**（`osascript display notification`） | **降级**（`TrayIcon.displayMessage`，待实机验证） | **原生适配**（`notify-send`，待实机验证） | **原生适配**（`notify-send`，待实机验证） |
| 中文 IME / 高 DPI / 多屏 / 缩放 | **已提供测试面板**（macOS Retina + `0.75x–1.5x` 缩放） | 待实机验证 | 待实机验证 | 待实机验证 |

## 2. 本机验证环境与命令

- **开发机**：macOS (`arm64`), JDK `21.0.12.1` (Microsoft OpenJDK), Gradle `8.14.7`, Kotlin `2.1.21`, Compose Multiplatform `1.8.2`
- **构建与测试命令**：
  ```bash
  cd apps/desktop
  ./gradlew test
  ./gradlew run
  ```

## 3. Windows / Linux 实机验证清单（M0 验收前必填）

在目标 Windows 10/11 与 Linux（X11 / Wayland）机器上运行 `./gradlew run` 并打开 **M0面板**，逐项勾选：

- [ ] 透明无边框渲染无黑边/白底闪烁
- [ ] 拖拽桌宠跨显示器移动平滑，点击聊天输入框不误触拖拽
- [ ] 聊天框中文输入法（搜狗/微软拼音/Fcitx5/IBus）候选框跟随正常、回车发送与 Shift+Enter 正常
- [ ] 切换缩放 (`0.75x / 1.0x / 1.25x / 1.5x`) 与高 DPI 显示器下清晰无裁切
- [ ] 点击“鼠标点穿”后 6 秒内自动恢复，且托盘“强制关闭鼠标点穿”可立即恢复
- [ ] 开启“收起聊天时不抢焦点”后点击桌宠不打断当前编辑器输入焦点；展开聊天后可正常输入
- [ ] 托盘菜单与系统通知正常弹出；断开副屏后“恢复默认位置”可找回窗口
- [ ] Codex Pets 素材加载：加载内置 `DSH Buddy` 与至少一个外部 Codex Pets 目录（`pet.json` + `spritesheet.webp`）动画正常
