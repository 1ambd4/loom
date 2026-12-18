//! The desktop retains one workspace so inspector requests never reparse the file.
use std::{collections::HashMap, path::PathBuf, sync::Arc};

use loom_ir::Graph;
use loom_onnx::Model;
use loom_view::{DiffView, GraphView, NodeDetail, NodeLocation, NodeSummary};
use serde::{Deserialize, Serialize};
use tauri::{
    async_runtime::{self, Mutex},
    State,
};

use crate::error::CommandError;

#[derive(Default)]
pub struct ModelState(Arc<Mutex<Store>>);

#[derive(Default)]
struct Store {
    serial: u64,
    latest_request: u64,
    current: Option<Workspace>,
}

struct Workspace {
    left: LoadedModel,
    right: Option<LoadedModel>,
}

struct LoadedModel {
    model: Model,
    graph: Graph,
    locations: HashMap<String, NodeLocation>,
}

impl LoadedModel {
    fn open(path: PathBuf) -> Result<Self, CommandError> {
        let model = Model::from_path(path)?;
        let graph = Graph::from_model(&model)?;
        Ok(Self {
            model,
            graph,
            locations: HashMap::new(),
        })
    }

    fn index(&mut self, view: &GraphView<NodeSummary>) {
        self.locations = view
            .nodes
            .iter()
            .map(|node| (node.id.clone(), node.detail.location))
            .collect();
    }
}

#[derive(Serialize)]
pub struct ModelResponse<T> {
    session: u64,
    #[serde(flatten)]
    view: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelSide {
    Left,
    Right,
}

async fn model_work<T: Send + 'static>(
    state: State<'_, ModelState>,
    work: impl FnOnce(&mut Store) -> Result<T, CommandError> + Send + 'static,
) -> Result<T, CommandError> {
    // Wait asynchronously before taking up a blocking thread. A second drop
    // cannot decode another pair of large files while this one is being built.
    let mut store = Arc::clone(&state.0).lock_owned().await;
    async_runtime::spawn_blocking(move || work(&mut store))
        .await
        .map_err(|error| CommandError::new("internal", error.to_string()))?
}

impl Store {
    fn replace<T>(
        &mut self,
        request: Option<u64>,
        load: impl FnOnce() -> Result<(Workspace, T), CommandError>,
    ) -> Result<ModelResponse<T>, CommandError> {
        if let Some(request) = request {
            if request < self.latest_request {
                return Err(CommandError::new("internal", "Model request was replaced"));
            }
            self.latest_request = request;
        }
        // The frontend has left the previous workspace when it starts loading.
        // Release its decoded tensors before allocating the next pair.
        self.current = None;
        let (workspace, view) = load()?;
        self.serial += 1;
        self.current = Some(workspace);
        Ok(ModelResponse {
            session: self.serial,
            view,
        })
    }

    fn model(&self, session: u64, side: ModelSide) -> Result<&LoadedModel, CommandError> {
        let workspace = self.current.as_ref().filter(|_| session == self.serial);
        let model = workspace.and_then(|workspace| match side {
            ModelSide::Left => Some(&workspace.left),
            ModelSide::Right => workspace.right.as_ref(),
        });
        model.ok_or_else(|| CommandError::new("internal", "Model workspace is no longer open"))
    }
}

#[tauri::command]
pub async fn open_model(
    path: PathBuf,
    request: Option<u64>,
    state: State<'_, ModelState>,
) -> Result<ModelResponse<GraphView<NodeSummary>>, CommandError> {
    model_work(state, move |store| {
        store.replace(request, || {
            let mut left = LoadedModel::open(path)?;
            let view = loom_view::build_graph_summary(&left.model, &left.graph)?;
            left.index(&view);
            Ok((Workspace { left, right: None }, view))
        })
    })
    .await
}

#[tauri::command]
pub async fn diff_models(
    left: PathBuf,
    right: PathBuf,
    request: Option<u64>,
    state: State<'_, ModelState>,
) -> Result<ModelResponse<DiffView<NodeSummary>>, CommandError> {
    model_work(state, move |store| {
        store.replace(request, || {
            let mut left = LoadedModel::open(left)?;
            let mut right = LoadedModel::open(right)?;
            let diff = loom_diff::diff(&left.graph, &right.graph);
            let view = loom_view::build_diff_summary(
                &left.model,
                &left.graph,
                &right.model,
                &right.graph,
                &diff,
            )?;
            left.index(&view.left);
            right.index(&view.right);
            Ok((
                Workspace {
                    left,
                    right: Some(right),
                },
                view,
            ))
        })
    })
    .await
}

#[tauri::command]
pub async fn node_detail(
    session: u64,
    side: ModelSide,
    id: String,
    state: State<'_, ModelState>,
) -> Result<NodeDetail, CommandError> {
    model_work(state, move |store| {
        let loaded = store.model(session, side)?;
        let location =
            loaded.locations.get(&id).copied().ok_or_else(|| {
                CommandError::new("internal", "Node is not in the active workspace")
            })?;
        loom_view::DetailIndex::new(&loaded.model)
            .detail(&loaded.graph, location)
            .ok_or_else(|| CommandError::new("internal", "Node details are unavailable"))
    })
    .await
}

#[tauri::command]
pub async fn tensor_preview(
    session: u64,
    side: ModelSide,
    name: String,
    location: Option<[usize; 3]>,
    state: State<'_, ModelState>,
) -> Result<Option<Vec<String>>, CommandError> {
    model_work(state, move |store| {
        let loaded = store.model(session, side)?;
        Ok(loom_view::expanded_preview(&loaded.model, &name, location))
    })
    .await
}
