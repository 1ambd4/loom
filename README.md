# Loom

A desktop app for viewing and comparing ONNX models.

## Screenshots

Compare two versions of the [example model](example/) side by side, with added, removed, and changed operators highlighted.

![Loom comparing two Mini ResNet graphs with highlighted changes and a comparison overview](doc/images/model-comparison.png)

Explore operator hotspots and the inference timeline from an ONNX Runtime profile.

![Loom showing a profiled Mini ResNet graph, inference timeline, and operator hotspots](doc/images/model-profiling.png)

## Development

You'll need Rust 1.92 or later, Node.js 22.12 or later, pnpm 12.29, and Tauri 2.

```sh
cd client
pnpm install
pnpm dev
```

Run the Rust tests and formatting check from the repository root:

```sh
cargo test --workspace
cargo +stable fmt --all -- --check
```

From `client/`, type-check, test, and build the frontend:

```sh
pnpm typecheck
pnpm test:unit
pnpm build
```

If you haven't configured a private signing key for the updater, `pnpm build` will fail at the signing step. To package the app locally, skip signing:

```sh
pnpm tauri build --no-sign
```

## Credits

Loom uses [Netron](https://github.com/lutzroeder/netron)'s grapher to lay out computation graphs. Thanks to the Netron project and its contributors.
