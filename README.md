# Loom

桌面端 ONNX 模型查看与对比工具。

## 运行

需要 Rust 1.85+、Node.js 22.12+、pnpm 12.29，以及 Tauri 2。

```sh
cd client
pnpm install
pnpm dev
```

## 开发

在仓库根目录运行 Rust 测试和格式检查：

```sh
cargo test --workspace
cargo +stable fmt --all -- --check
```

在 `client/` 运行前端检查、测试和构建：

```sh
pnpm typecheck
pnpm test:unit
pnpm build
```

## 致谢

计算图布局使用了 [Netron](https://github.com/lutzroeder/netron) 的 grapher，感谢 Netron 项目及其贡献者。
