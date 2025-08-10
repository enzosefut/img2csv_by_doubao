=======
# 表格识别 - 豆包视觉（Doubao Vision Table Extractor）

基于豆包视觉模型（火山方舟 ARK）的本地 Web 应用：批量上传图片，逐张识别表格，并合并导出为 CSV 文件。

## 功能特性

- 多图上传，逐张识别并收集结果
- 实时进度条与逐项状态展示
- 一键合并导出 CSV，包含来源文件名列
- 可自选 CSV 保存目录（内置 Windows 目录浏览器；Chromium 浏览器支持原生目录选择）
- 可通过环境变量自定义模型、API 路径、超时、图片字段格式与默认提示词
- 提供健康检查与连通性测试接口，便于排障

## 运行环境

- Node.js 16+（建议 18+）
- 火山方舟 ARK 访问凭证（`ARK_API_KEY`）
- 任意现代浏览器（Chromium 家族可原生目录选择）

## 安装

```bash
npm install
```

建议创建并配置 `.env`（若仓库未提供，可参考下方样例自建）：

```ini
# 必填
ARK_API_KEY=替换为你的方舟 API Key

# 选填：服务与模型
PORT=3000
ARK_BASE_URL=https://ark.cn-beijing.volces.com
ARK_COMPLETIONS_PATH=/api/v3/chat/completions
ARK_MODEL=doubao-1.5-vision-pro-32k-250115
ARK_TIMEOUT_MS=180000

# 选填：图片字段风格（与不同 SDK/版本兼容）
# ARK_IMAGE_TYPE=image_url | input_image
ARK_IMAGE_TYPE=image_url
# ARK_IMAGE_SHAPE=object | string
ARK_IMAGE_SHAPE=object
# 是否携带高细节参数
ARK_IMAGE_INCLUDE_DETAIL=false

# 选填：默认输出目录与默认提示词
DEFAULT_OUTPUT_DIR=output
TABLE_PROMPT=请从图片中识别表格内容，并严格以 CSV 纯文本格式输出：\n- 仅输出 CSV，无需任何解释性文字或 Markdown 代码块；\n- 逗号分隔，必要时对包含逗号或换行的单元格使用双引号；\n- 按图片中的表格原始顺序逐行输出。

# 选填：代理设置（方式一：显式）
# PROXY_PROTOCOL=http
# PROXY_HOST=127.0.0.1
# PROXY_PORT=7890
# PROXY_USERNAME=
# PROXY_PASSWORD=

# 选填：代理设置（方式二：标准环境变量）
# HTTP_PROXY=http://127.0.0.1:7890
# HTTPS_PROXY=http://127.0.0.1:7890

# 兼容变量（不推荐，仅作后向兼容）
# DOUABO_VISION_MODEL=
```

## 启动

- 开发/本地运行
  ```bash
  npm start
  # 或
  node server.js
  ```
  启动成功后访问 `http://localhost:3000/`。

- 指定端口（示例 4000）
  ```bash
  # Windows PowerShell
  $env:PORT=4000; node server.js
  # Windows cmd
  set PORT=4000 && node server.js
  # macOS/Linux
  PORT=4000 node server.js
  ```

## 使用方法

1) 打开页面后，拖拽或选择多张含表格的图片
2) 可选：点击“选择文件夹”挑选 CSV 保存目录（不选则保存到 `DEFAULT_OUTPUT_DIR`）
3) 点击“开始识别”，系统会逐张上传至服务端识别
4) 进度区域实时反馈每张图片的状态
5) 完成后自动合并导出 CSV，并显示保存路径（同时弹出完成提示）

说明：提示词由服务端固定使用 `TABLE_PROMPT`（如未设定则用内置默认提示），前端不提供自定义输入框。

## 接口与行为

- `POST /api/process-one`：单张识别（前端逐张调用）
  - 表单字段：`image`（文件）、`csv_dir`（可选保存目录）
  - 响应：`{ filename, content }` 或 `{ filename, error }`

- `POST /api/save-csv`：根据前端收集的 `results` 合并并保存 CSV
  - 请求体：`{ results: Array<{ filename, content | error }>, csv_dir?: string }`
  - 响应：`{ ok, csv_path, csv_dir, csv_text }`

- `POST /api/process`：一次性批处理多图（后端串行识别并保存）
  - 表单字段：`images[]`（最多 20 张）、`csv_dir`（可选）
  - 响应包含每张结果及最终 CSV 信息

- `GET /api/directories`：目录浏览（用于非原生目录选择的回退方案）
  - Windows 下会返回可用盘符列表；也支持传入 `?path=` 浏览下级目录

- `GET /api/health`：健康检查（快速握手 ARK 基础域）
- `GET /api/test-ark`：文本连通性测试（POST 到 `chat/completions`）
- `GET /api/test-ark-image`：图片体连通性测试（验证是否被网络/代理拦截）

## 识别与合并逻辑

- 服务端按设定模型与提示词，将图片以 DataURL 形式传入（可选为 `image_url` 或 `input_image`，且 `object`/`string` 两种形态可选），必要时附带 `detail: 'high'`
- 对每张图片的识别结果做简易 CSV 判定：若像 CSV 则逐行拆分并在首列附上原始文件名，否则按“文件名 + 文本”一行保存
- 合并后的 CSV 文件命名如 `output/doubao_tables_<timestamp>.csv`

## 常见问题（FAQ）

- 启动报错“缺少 ARK_API_KEY”：请在项目根目录创建 `.env` 并设置 `ARK_API_KEY`，重启服务
- 长时间无响应或超时：检查网络、代理与 `ARK_BASE_URL`/`ARK_COMPLETIONS_PATH` 配置；必要时增大 `ARK_TIMEOUT_MS`
- DNS 解析失败：留意终端报错信息，可能为本机 DNS/代理问题
- 目录选择权限/不可写：确认目标路径存在且具备写入权限；或改用默认 `DEFAULT_OUTPUT_DIR`
- 浏览器不支持原生目录选择：会自动启用内置目录浏览器（通过后端 `GET /api/directories` 实现）

## 目录结构

```
doubao_vision/
  public/
    index.html      # 前端页面与交互
    script.js       # 前端逻辑（逐张上传、进度、合并保存）
    style.css       # 简洁深色风格样式
  server.js         # Express 后端与对接 ARK 接口
  output/           # 默认导出目录（可配置）
  package.json
  README.md
```

## 许可证

本项目未显式声明许可证，默认保留所有权利。如需商用/二次分发，请先联系维护者或在仓库中添加合适的 LICENSE。
>>>>>>> 16c67c7 (新增项目项目描述、前端页面、样式和后端逻辑。实现了图像上传、表格识别及CSV导出功能，并提供健康检查和目录浏览接口。)
