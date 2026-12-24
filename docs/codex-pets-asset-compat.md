# Codex Pets 素材兼容规范

FloatingAssistant 的桌宠素材格式与 **Codex Pets** 完全兼容：你可以直接把现成的 Codex Pets 素材目录放到本机目录，或在 M0 控制面板中直接选择目录加载，无需二次转换。

## 1. 目录结构

一个标准的 Codex Pets 素材包是一个独立文件夹，包含 `pet.json` 与精灵图（`.webp` 或 `.png`）：

```text
my-custom-pet/
├── pet.json
└── spritesheet.webp   # 或 spritesheet.png
```

## 2. 精灵图网格规范

- **单帧尺寸**：`192 × 208 px`
- **固定列数**：`8 列`
- **v1 格式（`spriteVersionNumber: 1`）**：`8 × 9` 网格，总尺寸 `1536 × 1872 px`
- **v2 格式（`spriteVersionNumber: 2`）**：`8 × 11` 网格，总尺寸 `1536 × 2288 px`（在 v1 基础上增加第 9–10 行共 16 个顺时针视线追踪方向，0 号朝向 12 点钟方向）
- 未使用的帧格保持完全透明；加载器会在未显式指定帧数时自动扫描透明像素，跳过空帧。

## 3. 行号与 DSH 桌宠状态映射

| 行号 (0-indexed) | Codex Pets 状态名 | FloatingAssistant / DSH 映射语义 |
| --- | --- | --- |
| `0` | `idle` | 空闲 / 待机（v2 下空闲时可启用鼠标视线追踪） |
| `1` | `running-right` | 向右移动 |
| `2` | `running-left` | 向左移动 |
| `3` | `waving` | 本轮任务完成 / 打招呼提醒 |
| `4` | `jumping` | 点击桌宠互动 / 开心反馈 |
| `5` | `failed` | 任务失败 / 工具异常 |
| `6` | `waiting` | 等待权限审批 / 等待用户回答 |
| `7` | `running` | 思考中 / 工具执行中 |
| `8` | `review` | 检查输出 / 审阅状态 |
| `9–10` | *(v2 Look Directions)* | 16 方向鼠标视线追踪（顺时针） |

## 4. `pet.json` 清单格式

支持标准 Codex Pets 清单以及可选的扩展 `animation` 块（未知字段自动忽略）：

```json
{
  "id": "my-custom-pet",
  "displayName": "My Custom Pet",
  "description": "Custom Codex Pets companion.",
  "spriteVersionNumber": 2,
  "spritesheetPath": "spritesheet.webp",
  "animation": {
    "autoDetectFrames": true,
    "idleSlowdown": 1,
    "states": {
      "idle": {
        "row": 0,
        "frames": 6,
        "frameDurationMs": [260, 140, 140, 180, 140, 260]
      }
    }
  }
}
```

## 5. 自动发现路径

启动时自动扫描以下目录中的子文件夹（含 `pet.json`）：

- macOS / Linux：`~/.codex/pets/`、`~/.floating-assistant/pets/`
- macOS 备选：`~/Library/Application Support/Codex/pets/`
- Windows：`%APPDATA%\codex\pets\`、`%USERPROFILE%\.floating-assistant\pets\`

内置默认占位包位于 `apps/desktop/src/main/resources/pets/default-dsh-pet/`，本身即为一份可直接复用的 Codex Pets v2 规范包（`1536 × 2288` 无损 WebP）。
