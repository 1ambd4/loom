# Running the example models

From the `example` directory, set up a Python 3.12 environment with NumPy and ONNX Runtime:

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install numpy onnxruntime
```

Run either model on CPU. The script feeds both models the same seeded synthetic image
and prints the ten output probabilities.

```sh
python run_model.py
python run_model.py mini-resnet-332-modified.onnx
```

To generate profiles, choose a directory and the number of inference runs to record:

```sh
python run_model.py --runs 10 --profile-dir profiles
python run_model.py mini-resnet-332-modified.onnx --runs 10 --profile-dir profiles
```

The script prints the path to each timestamped ONNX Runtime trace. Open the corresponding
`.onnx` file in Loom and import its trace JSON in the Profile view. By default, graph
optimizations are disabled so the trace events match the input model's nodes.

Use `--save-model` to enable ONNX Runtime's extended graph optimizations and export the
result beside the script. The default filename is `mini-resnet-332-optimized.onnx`. Pass a
different filename to keep multiple exports; existing files are not overwritten.

```sh
python run_model.py --save-model
python run_model.py mini-resnet-332-modified.onnx --save-model mini-resnet-332-modified-optimized.onnx
```

If you also pass `--profile-dir`, open the exported model in Loom to view that trace.
