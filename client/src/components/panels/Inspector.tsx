import { tensorPreview } from "@/lib/api";
import {
  createContext,
  useContext,
  useState,
  Fragment,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  Box,
  FileBox,
  ChevronRight,
  CircleDot,
  Sigma,
  Waypoints,
} from "lucide-react";

import { DetailGroup } from "@/components/panels/DetailGroup";
import { cn } from "@/lib/utils";
import type {
  MetaPair,
  ModelMeta,
  NodeDetail,
  NodeKind,
  RenderNode,
  TensorMetaView,
  ValueRef,
} from "@/types/loom";

const ModelPath = createContext<string | null>(null);

/** 节点角色 → 图标 + 中文名。 */
const KIND_META: Record<
  NodeKind,
  { label: string; icon: ComponentType<{ className?: string }> }
> = {
  operator: { label: "算子", icon: Box },
  graph_input: { label: "图输入", icon: Waypoints },
  graph_output: { label: "图输出", icon: CircleDot },
  initializer: { label: "常量", icon: Sigma },
};

export interface InspectorProps {
  /** 当前选中的节点；``null`` 时显示模型信息。 */
  node: RenderNode | null;
  onBack?: () => void;
  comparisonSide?: "A" | "B";
  /** 当前模型的元信息；没有打开模型时为 ``null``。 */
  meta?: ModelMeta | null;
  /** 解析该模型所用的 ONNX schema 版本（来自后端 `DESCRIPTOR_ONNX_VERSION`）。 */
  onnxVersion?: string | null;
  className?: string;
}

/** 节点详情沿用后端的展示字符串，仅合并重复信息。 */
export function Inspector(props: InspectorProps): JSX.Element {
  const { node, meta, onnxVersion = null, className } = props;

  if (!node) {
    return (
      <div className={cn("flex h-full min-h-0 flex-col", className)}>
        {meta === undefined || meta === null ? (
          <div className="flex flex-1 items-center justify-center px-6 text-center">
            <p className="text-xs text-muted-foreground">
              点击图上的任意节点查看详情
            </p>
          </div>
        ) : (
          <ModelSummary meta={meta} onnxVersion={onnxVersion} />
        )}
      </div>
    );
  }

  const detail = node.detail;
  const kind = KIND_META[detail.kind];
  const Icon = kind.icon;

  const title =
    detail.kind === "operator"
      ? detail.op_type || detail.op_id || node.label
      : node.label;
  const subtitle = detail.kind === "operator" ? detail.name : detail.op_id;

  return (
    <ModelPath.Provider value={meta?.path ?? null}>
      <div
        key={JSON.stringify([meta?.path, node.id])}
        className={cn(
          "h-full min-h-0 overflow-y-auto bg-background pb-4 [overflow-wrap:anywhere]",
          className,
        )}
      >
        <header className="mb-1 border-b border-border px-4 py-4">
          {props.onBack && (
            <div className="mb-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <button
                onClick={props.onBack}
                className="-ml-1 flex items-center gap-1 rounded-sm px-1 py-0.5 hover:bg-surface-hover hover:text-foreground"
              >
                <ArrowLeft className="size-3.5" />
                {props.comparisonSide ? "对比概览" : "模型概览"}
              </button>
              {props.comparisonSide && (
                <span
                  className="min-w-0 flex-1 truncate text-right"
                  title={meta?.file_name}
                >
                  {props.comparisonSide} · {meta?.file_name}
                </span>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
            <span
              className="flex size-8 shrink-0 items-center justify-center rounded-md bg-info-subtle text-info"
              title={kind.label}
            >
              <Icon className="size-[18px]" aria-hidden="true" />
              <span className="sr-only">{kind.label}</span>
            </span>
            <h2
              aria-label={
                detail.kind === "operator" ? detail.op_id || title : undefined
              }
              title={detail.op_id}
              className="min-w-0 max-w-[calc(100%-2.75rem)] flex-auto text-[17px] font-semibold leading-6"
            >
              <NodePath name={title} />
            </h2>
            {detail.domain && (
              <span className="max-w-full rounded-sm bg-muted px-2 py-1 font-mono text-xs leading-4 text-muted-foreground">
                {detail.domain}
                {detail.schema_version != null && ` v${detail.schema_version}`}
                {detail.overload && ` · ${detail.overload}`}
              </span>
            )}
          </div>
          {subtitle && subtitle !== title && (
            <p className="mt-2.5 font-mono text-xs leading-[18px] text-muted-foreground">
              <NodePath name={subtitle} />
            </p>
          )}
        </header>

        {detail.kind !== "operator" && detail.output_shapes.length > 0 && (
          <DetailGroup variant="inspector" title="类型与形状">
            <p className="font-mono text-xs">
              {detail.output_shapes.join(", ")}
            </p>
          </DetailGroup>
        )}
        <Ports title="输入" names={detail.input_names} values={detail.inputs} />
        <Ports
          title="输出"
          names={detail.output_names}
          values={detail.outputs}
        />
        {detail.attributes.length > 0 && (
          <DetailGroup
            variant="inspector"
            title="属性"
            count={detail.attributes.length}
          >
            <ul className="divide-y divide-border/70 rounded-md border border-border bg-card">
              {detail.attributes.map((attr) => (
                <li key={attr.name}>
                  <DetailRow
                    summary={
                      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1 font-mono text-xs leading-[18px]">
                        <span className="min-w-0 font-semibold">
                          {attr.name}
                        </span>
                        <span className="ml-auto max-h-32 min-w-0 overflow-y-auto whitespace-pre-wrap text-muted-foreground">
                          {attr.value}
                        </span>
                      </span>
                    }
                  >
                    {attr.kind && attr.kind !== "unknown" && (
                      <div className="space-y-2">
                        类型{" "}
                        <span className="font-mono">
                          {attributeTypes[attr.kind] ?? attr.kind}
                        </span>
                        {attr.description && <p>{attr.description}</p>}
                        {attr.tensors?.map((tensor, i) => (
                          <TensorDetails key={i} tensor={tensor} />
                        ))}
                      </div>
                    )}
                  </DetailRow>
                </li>
              ))}
            </ul>
          </DetailGroup>
        )}

        {detail.metadata.length > 0 && (
          <DetailGroup
            variant="inspector"
            title="节点元信息"
            count={detail.metadata.length}
          >
            <MetaList items={detail.metadata} />
          </DetailGroup>
        )}

        {detail.doc_string !== "" && (
          <DetailGroup variant="inspector" title="说明">
            <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
              {detail.doc_string}
            </p>
          </DetailGroup>
        )}

        {detail.subgraph_count > 0 && (
          <DetailGroup
            variant="inspector"
            title="子图"
            count={detail.subgraph_count}
          >
            <p className="text-xs text-muted-foreground">
              该节点含 {detail.subgraph_count}{" "}
              个子图，当前版本暂不支持展开查看。
            </p>
          </DetailGroup>
        )}
      </div>
    </ModelPath.Provider>
  );
}

/** 窄栏优先在路径分隔符后换行，复制名称时保留原文。 */
function NodePath({ name }: { name: string }): JSX.Element {
  return (
    <>
      {name.split("/").map((part, index) => (
        <Fragment key={index}>
          {index > 0 && (
            <>
              /<wbr />
            </>
          )}
          {part}
        </Fragment>
      ))}
    </>
  );
}

function Ports(props: {
  title: "输入" | "输出";
  names?: string[];
  values: (ValueRef | null)[];
}): JSX.Element | null {
  const { title, values } = props;
  if (!values.length) return null;
  return (
    <DetailGroup
      variant="inspector"
      title={title}
      count={values.length}
      initiallyOpen={!!props.names?.length}
    >
      <ol
        start={0}
        className="divide-y divide-border/70 rounded-md border border-border bg-card"
      >
        {values.map((value, index) => {
          const slot = props.names?.[index] || String(index);
          return (
            <li key={index}>
              {value &&
              (value.name || title !== "输出" || value.initializer) ? (
                <ValueLine slot={slot} value={value} />
              ) : (
                <div className="flex items-baseline justify-between gap-3 px-3 py-2.5 text-xs text-muted-foreground">
                  <span className="font-mono">{slot}</span>
                  <span>
                    {title === "输出" ? "可选输出未连接" : "可选输入未连接"}
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </DetailGroup>
  );
}

function Section(props: { title: string; children: ReactNode }): JSX.Element {
  return (
    <section className="px-4 pt-4">
      <h3 className="mb-2.5 text-[13px] font-semibold">{props.title}</h3>
      {props.children}
    </section>
  );
}

/** 模型概览与节点面板共用标题层级和信息分组。 */
function ModelSummary(props: {
  meta: ModelMeta;
  onnxVersion: string | null;
}): JSX.Element {
  const { meta, onnxVersion } = props;
  const kib = meta.size / 1024;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-5 [overflow-wrap:anywhere]">
      <header className="flex items-center gap-2.5 border-b border-border px-4 py-4">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-info-subtle text-info">
          <FileBox className="size-5" />
        </div>
        <div className="min-w-0">
          <h2
            className="text-sm font-semibold leading-5"
            title={meta.path ?? meta.file_name}
          >
            {meta.file_name}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            ONNX ·{" "}
            {kib >= 1024
              ? `${(kib / 1024).toFixed(1)} MiB`
              : `${kib.toFixed(1)} KiB`}
          </p>
        </div>
      </header>

      <Section title="版本">
        <dl className="divide-y divide-border/60 rounded-md border border-border bg-card px-3 text-xs">
          <MetaRow label="model_version" value={String(meta.model_version)} />
          <MetaRow label="ir_version" value={String(meta.ir_version)} />
          <MetaRow
            label="ONNX schema"
            value={onnxVersion === null ? "（未知）" : onnxVersion}
          />
        </dl>
      </Section>

      <Section title="来源">
        <dl className="divide-y divide-border/60 rounded-md border border-border bg-card px-3 text-xs">
          <MetaRow
            label="producer"
            value={
              meta.producer === ""
                ? "（未填写）"
                : `${meta.producer} ${meta.producer_version}`.trim()
            }
          />
          {meta.domain !== "" && <MetaRow label="domain" value={meta.domain} />}
          <MetaRow label="graph" value={meta.graph_name || "（未命名）"} />
          <MetaRow label="function" value={String(meta.function_count)} />
        </dl>
      </Section>

      {meta.opsets.length > 0 && (
        <Section title="算子集版本">
          <dl className="divide-y divide-border/60 rounded-md border border-border bg-card px-3 text-xs">
            {meta.opsets.map((opset) => (
              <MetaRow
                key={opset.domain}
                label={opset.display_domain}
                value={`v${opset.version}`}
              />
            ))}
          </dl>
        </Section>
      )}

      {meta.metadata.length > 0 && (
        <Section title="metadata_props">
          <MetaList items={meta.metadata} />
        </Section>
      )}

      {meta.doc_string !== "" && (
        <Section title="说明">
          <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
            {meta.doc_string}
          </p>
        </Section>
      )}
    </div>
  );
}

/** 「键 = 值」一行；值可能很长，用 break-words 而不是撑宽面板。 */
function MetaRow(props: { label: string; value: string }): JSX.Element {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 font-mono leading-[17px]">
      <dt className="min-w-0 text-muted-foreground">{props.label}</dt>
      <dd className="min-w-0 max-w-[60%] text-right text-foreground">
        {props.value}
      </dd>
    </div>
  );
}

const attributeTypes: Record<string, string> = {
  int: "int64",
  ints: "int64[]",
  float: "float32",
  floats: "float32[]",
  strings: "string[]",
  tensors: "tensor[]",
  subgraphs: "subgraph[]",
  sparse_tensors: "sparse_tensor[]",
  types: "type[]",
};

/** 二级展开独立于外层分组，没有更多信息的行不显示开关。 */
function DetailRow({
  summary,
  subline,
  initiallyOpen,
  children,
}: {
  summary: ReactNode;
  subline?: ReactNode;
  initiallyOpen?: boolean;
  children: ReactNode;
}): JSX.Element {
  const content = (
    <>
      <span className="flex min-w-0 items-start gap-2">
        {summary}
        {children && (
          <ChevronRight
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground group-open/row:rotate-90"
          />
        )}
      </span>
      {subline}
    </>
  );
  const row = "block min-w-0 px-3 py-2.5";
  if (!children) return <div className={row}>{content}</div>;
  return (
    <details open={initiallyOpen} className="group/row">
      <summary
        className={cn(
          row,
          "cursor-pointer list-none rounded-md hover:bg-surface-elevated-hover focus-visible:outline-ring [&::-webkit-details-marker]:hidden",
        )}
      >
        {content}
      </summary>
      <div className="space-y-2 px-3 pb-3 text-xs leading-[18px] text-muted-foreground">
        {children}
      </div>
    </details>
  );
}

function tensorType(tensor: TensorMetaView): string {
  return `${tensor.data_type}[${tensor.dims.join(", ")}]`;
}

/** 参数名和类型在首行对齐，值路径独占一行，保留完整可复制的原名。 */
function ValueLine({
  slot,
  value,
}: {
  slot: string;
  value: ValueRef;
}): JSX.Element {
  const { initializer, ty, description, denotation, quantization } = value;
  const hasType = !!ty && ty !== "?";
  const stored = initializer && tensorType(initializer);
  const conflicting = hasType && stored && ty !== stored;
  return (
    <DetailRow
      initiallyOpen={!!initializer?.preview && initializer.elements <= 16}
      summary={
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 font-mono text-[13px] leading-[18px]">
          <span className="min-w-0 font-semibold">{slot}</span>
          {stored && !conflicting && (
            <span className="ml-auto min-w-0 text-xs text-muted-foreground">
              {stored}
            </span>
          )}
        </span>
      }
      subline={
        <span className="mt-1 block font-mono text-xs leading-[18px] text-muted-foreground">
          <NodePath name={value.name || value.id} />
        </span>
      }
    >
      {(initializer ||
        hasType ||
        description ||
        denotation ||
        !!quantization?.length) && (
        <>
          {initializer ? (
            <TensorDetails
              name={value.name}
              tensor={initializer}
              declared={conflicting ? ty : undefined}
            />
          ) : (
            hasType && <span className="font-mono text-foreground">{ty}</span>
          )}
          {description && <p>{description}</p>}
          {denotation && <p>语义 {denotation}</p>}
          {!!quantization?.length && (
            <div>
              <p>量化标注</p>
              <MetaList items={quantization} />
            </div>
          )}
        </>
      )}
    </DetailRow>
  );
}

function TensorDetails({
  name,
  tensor,
  declared,
}: {
  name?: string;
  tensor: TensorMetaView;
  declared?: string;
}): JSX.Element {
  const stored = tensorType(tensor);
  const path = useContext(ModelPath);
  const [expanded, setExpanded] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const values = expanded ?? tensor.preview;
  async function expand() {
    if (!path || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const result = await tensorPreview(
        path,
        name ?? "",
        tensor.location ?? null,
      );
      if (!result || !tensor.preview?.every((v, i) => result[i] === v)) {
        setFailed(true);
      } else {
        setExpanded(result);
      }
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  const truncated = values && values.length < tensor.elements;
  return (
    <div className="space-y-2">
      {name === undefined && (
        <p className="font-mono text-foreground">{stored}</p>
      )}
      {declared && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
          <dt>声明</dt>
          <dd className="font-mono">{declared}</dd>
          <dt>存储</dt>
          <dd className="font-mono">{stored}</dd>
        </dl>
      )}
      {values ? (
        <>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-sm bg-info-subtle px-2.5 py-2 font-mono text-[13px] leading-5 text-foreground">
            {formatTensor(values, tensor.dims, !!truncated)}
          </pre>
          {truncated && (
            <p>
              展示前 {values.length} 项，共 {tensor.elements} 项
              {path && !expanded && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={expand}
                  className="ml-1 text-info hover:underline"
                >
                  {loading ? "读取中…" : "查看更多"}
                </button>
              )}
              {failed && <span role="alert"> 读取失败，请重新打开模型</span>}
            </p>
          )}
        </>
      ) : tensor.source === "external" ? (
        <p>
          数值存放在外部文件{" "}
          <span className="font-mono">{tensor.external_file}</span>
          ，本版暂不支持读取
        </p>
      ) : (
        <p>暂无可用的张量数值</p>
      )}
      <div className="flex flex-wrap items-baseline gap-x-2 text-[11px] leading-4">
        {tensor.category && <span>{tensor.category}</span>}
        {tensor.category && <span aria-hidden="true">·</span>}
        <span className="font-mono">{tensor.source}</span>
      </div>
    </div>
  );
}

/** 仅遍历预览内的元素，避免用模型提供的维度分配数组。 */
function formatTensor(
  values: string[],
  dims: number[],
  truncated: boolean,
): string {
  if (!dims.length) return values[0] ?? "";
  if (!values.length) return "[]";
  if (dims.length > 16 || dims.some((d) => d <= 0))
    return "[" + values.join(", ") + (truncated ? ", …]" : "]");
  let cursor = 0;
  function render(axis: number): string {
    const parts: string[] = [];
    const last = axis === dims.length - 1;
    while (parts.length < dims[axis] && cursor < values.length) {
      parts.push(last ? values[cursor++] : render(axis + 1));
    }
    if (truncated && parts.length < dims[axis]) parts.push("…");
    return "[" + parts.join(last ? ", " : ",\n" + " ".repeat(axis + 1)) + "]";
  }
  return render(0);
}

function MetaList(props: { items: MetaPair[] }): JSX.Element {
  return (
    <dl className="divide-y divide-border/60 rounded-md border border-border bg-card px-3 text-xs">
      {props.items.map((item, index) => (
        <MetaRow
          key={`${item.key}-${index}`}
          label={item.key}
          value={item.value}
        />
      ))}
    </dl>
  );
}

/** 供测试/外部复用：判断一个 detail 是否值得展示（有内容可看）。 */
export function hasDetailContent(detail: NodeDetail): boolean {
  return (
    detail.inputs.length > 0 ||
    detail.outputs.length > 0 ||
    detail.attributes.length > 0 ||
    detail.doc_string !== ""
  );
}
