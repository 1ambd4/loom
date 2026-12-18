//! Tauri 命令层：一域一文件，`pub use` 重导出。
//!
//! 命令文件只做两件事：**把参数变成后端调用**、**把结果变成 DTO**。
//! 任何解析/推导都在 `crates/` 里，这样命令层可以薄到不需要单独的测试。

mod app_update;
mod build_info;
mod model;
mod profile;

pub use app_update::*;
pub use build_info::*;
pub use model::*;
pub use profile::*;
