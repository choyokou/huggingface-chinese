# Hugging Face 中文汉化插件

这是一个面向 `huggingface.co` 的浏览器扩展，用本地词库把页面中的菜单、按钮、筛选器、标签、提示语和常见时间文案汉化为简体中文。

## 功能

- 覆盖 `https://huggingface.co/*`
- 本地词库替换，不依赖在线翻译接口
- 支持动态页面和 SPA 导航后的自动重扫
- 支持弹窗开关，可关闭汉化或关闭属性翻译
- 默认跳过模型卡、数据集卡、Markdown 正文、代码块、输入编辑区，避免改写用户内容或示例代码

## 安装

1. 打开 Chrome 或 Edge 的扩展管理页。
2. 开启“开发者模式”。
3. 点击“加载已解压的扩展程序”。
4. 选择本目录 `huggingface-chinese`。
5. 打开或刷新任意 Hugging Face 页面。

## 目录

- `manifest.json`：浏览器扩展声明
- `locals.js`：本地汉化词库
- `content.js`：DOM 扫描、替换、动态监听和恢复逻辑
- `popup/`：扩展弹窗

## 说明

实现方式参考了 `MaydayV/github-chinese` 的“本地词库 + DOM 替换 + MutationObserver”思路，但没有复用 GitHub 词库。后续可以直接在 `locals.js` 中补充 Hugging Face 新页面的词条。
