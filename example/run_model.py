import argparse
from pathlib import Path


EXAMPLE_DIR = Path(__file__).resolve().parent
DEFAULT_OPTIMIZED_MODEL = "mini-resnet-332-optimized.onnx"


def main() -> None:
    parser = argparse.ArgumentParser(description="Run a Loom example model on CPU.")
    parser.add_argument(
        "model",
        nargs="?",
        type=Path,
        default=EXAMPLE_DIR / "mini-resnet-332.onnx",
        help="path to either example model (default: mini-resnet-332.onnx)",
    )
    parser.add_argument("--runs", type=int, default=1, help="inference runs (default: 1)")
    parser.add_argument("--profile-dir", type=Path, help="record an ORT trace in this directory")
    parser.add_argument(
        "--save-model",
        "--save_model",
        nargs="?",
        const=DEFAULT_OPTIMIZED_MODEL,
        metavar="FILENAME",
        help=f"save the optimized ONNX model beside the script (default: {DEFAULT_OPTIMIZED_MODEL})",
    )
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be at least 1")
    if not args.model.is_file():
        parser.error(f"model file not found: {args.model}")

    optimized_model = None
    if args.save_model is not None:
        filename = Path(args.save_model)
        if filename.name != args.save_model or filename.suffix.lower() != ".onnx":
            parser.error("--save-model expects a filename ending in .onnx")
        optimized_model = EXAMPLE_DIR / filename
        if optimized_model.exists() or optimized_model.is_symlink():
            parser.error(f"output already exists: {optimized_model}; choose another filename")

    import numpy as np
    import onnxruntime as ort

    options = ort.SessionOptions()
    if optimized_model is None:
        # Keep the operator names so Loom can link trace events to the input graph.
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    else:
        # Apply operator fusions without hardware-specific layout changes.
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_EXTENDED
        options.optimized_model_filepath = str(optimized_model)
    if args.profile_dir is not None:
        args.profile_dir.mkdir(parents=True, exist_ok=True)
        options.enable_profiling = True
        options.profile_file_prefix = str(args.profile_dir / (optimized_model or args.model).stem)
    session = ort.InferenceSession(
        str(args.model), sess_options=options, providers=["CPUExecutionProvider"]
    )

    image = np.random.default_rng(0).random((1, 3, 32, 32), dtype=np.float32)
    for _ in range(args.runs):
        (probabilities,) = session.run(["probabilities"], {"image": image})

    print(f"{args.model.name}: completed {args.runs} inference run(s)")
    print(f"probabilities: {probabilities[0]}")
    if optimized_model is not None:
        print(f"Optimized model: {optimized_model}")
    if args.profile_dir is not None:
        print(f"Profile: {session.end_profiling()}")


if __name__ == "__main__":
    main()
