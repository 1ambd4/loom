import { Fragment } from "react";
import {
  ArrowRight,
  Columns2,
  CheckCircle2,
  Minus,
  Pencil,
  Plus,
} from "lucide-react";

import { DetailGroup } from "@/components/panels/DetailGroup";
import { cn } from "@/lib/utils";
import type {
  MatchKind,
  NodeChangeView,
  NodeKind,
  PortChangeView,
  DiffSummary,
  WeightConsumerView,
  WeightDiffView,
  WeightTensorView,
} from "@/types/loom";

/** 配对方式 → 中文说明（悬停提示用）。 */
const MATCH_LABEL: Record<MatchKind, string> = {
  anchor: "图输入/输出同名配对",
  exact: "输入子树完全同构",
  local: "算子与属性相同、拓扑变化",
  op_type: "同算子类型兜底配对",
};

/** 只在图的一侧存在的节点（新增或删除）。 */
export interface SideNode {
  id: string;
  label: string;
  /**
   * 节点角色。
   *
   * 算子节点与伪节点（图输入 / 输出 / 权重）要分开列：它们对面那组计数
   * 本来就是分开的（`added` vs `added_values`），列表混在一起读起来
   * 就成了「新增 6，点开却是 18 条」。
   */
  kind: NodeKind;
}

export interface DiffSummaryPanelProps {
  summary: DiffSummary;
  /** 变化节点详情，点击时回调给上层做选中。 */
  changes: NodeChangeView[];
  /**
   * 只在右侧存在的节点（新增）。
   *
   * 单独传而不是让面板去筛 `GraphView.nodes`：面板只该负责渲染，
   * 判断「哪些节点算新增」属于视图层已经算好的事实。
   */
  added?: SideNode[];
  /** 只在左侧存在的节点（删除）。 */
  removed?: SideNode[];
  /** 来自单独权重报告的差异；主图不再显示这些卡片。 */
  weights?: WeightDiffView[];
  selectedId?: string | null;
  /** Expanded weight row; kept separate from graph-node selection. */
  expandedWeightId?: string | null;
  onSelectChange?: (id: string) => void;
  onSelectWeight?: (id: string) => void;
  onSelectConsumer?: (id: string) => void;
  className?: string;
}

/**
 * diff 模式下的右侧汇总面板。
 *
 * 展示顺序按「用户最想先知道的」排：先是不是真的有差异，再看四类计数，
 * 最后才是逐个变化的细节。计数为 0 的类别也保留（灰色显示），因为
 * 「确认了没有 added」本身是信息。
 */
export function DiffSummaryPanel(props: DiffSummaryPanelProps): JSX.Element {
  const {
    summary,
    changes,
    added = [],
    removed = [],
    weights = [],
    onSelectChange,
    onSelectWeight,
    onSelectConsumer,
    selectedId,
    expandedWeightId,
    className,
  } = props;
  // 别在这里判断「什么算算子」：`kind` 是后端给的，这里只按它分组。
  const groups = [
    { tone: "added", label: "新增", nodes: added },
    { tone: "removed", label: "删除", nodes: removed },
  ] as const;
  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="border-b border-border px-4 py-4">
          <h2 className="mb-3 flex items-center gap-2.5 text-base font-semibold">
            <span className="flex size-8 items-center justify-center rounded-md bg-info-subtle text-info">
              <Columns2 className="size-[18px]" />
            </span>
            对比概览
          </h2>
          {summary.empty ? (
            <div className="flex items-center gap-2 rounded-lg bg-success-subtle px-3 py-2">
              <CheckCircle2 className="size-4 shrink-0 text-success" />
              <p className="text-xs font-medium text-foreground">
                两张图结构完全一致
              </p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-4 divide-x divide-border rounded-md border border-border bg-card py-2.5">
                <Stat label="变化" value={summary.changed} tone="changed" />
                <Stat label="新增" value={summary.added} tone="added" />
                <Stat label="删除" value={summary.removed} tone="removed" />
                <Stat label="相同" value={summary.same} tone="same" />
              </div>
              {(summary.added_values > 0 || summary.removed_values > 0) && (
                <p className="mt-2 rounded-md bg-surface-muted px-2.5 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
                  另有值节点变化：
                  {summary.removed_values > 0 &&
                    `删除 ${summary.removed_values}`}
                  {summary.removed_values > 0 &&
                    summary.added_values > 0 &&
                    " · "}
                  {summary.added_values > 0 && `新增 ${summary.added_values}`}
                  <span className="ml-1">（图输入 / 输出 / 权重）</span>
                </p>
              )}
            </>
          )}
        </section>

        {weights.length > 0 && (
          <DetailGroup title="权重变化" count={weights.length}>
            <WeightDiffList
              weights={weights}
              selectedId={expandedWeightId}
              onSelect={onSelectWeight}
              onSelectConsumer={onSelectConsumer}
            />
          </DetailGroup>
        )}

        {summary.meta_notes.length > 0 && (
          <DetailGroup title="模型信息差异" count={summary.meta_notes.length}>
            <ul className="space-y-1">
              {summary.meta_notes.map((note, index) => (
                <li
                  key={index}
                  className="break-words text-xs text-muted-foreground"
                >
                  {note}
                </li>
              ))}
            </ul>
          </DetailGroup>
        )}

        {(summary.inputs.length > 0 || summary.outputs.length > 0) && (
          <DetailGroup
            title="图输入 / 输出"
            count={summary.inputs.length + summary.outputs.length}
          >
            <ul className="space-y-1.5">
              {summary.inputs.map((port) => (
                <PortLine key={`in:${port.name}`} port={port} />
              ))}
              {summary.outputs.map((port) => (
                <PortLine key={`out:${port.name}`} port={port} />
              ))}
            </ul>
          </DetailGroup>
        )}

        <DetailGroup title="节点变化" count={changes.length}>
          {changes.length === 0 ? (
            <p className="text-xs text-muted-foreground">没有变化的节点</p>
          ) : (
            <ul className="space-y-1">
              {changes.map((change) => (
                <li key={change.id}>
                  <ChangeLine
                    change={change}
                    selected={selectedId === change.id}
                    onSelect={onSelectChange}
                  />
                </li>
              ))}
            </ul>
          )}
        </DetailGroup>

        {groups.map(({ tone, label, nodes }) => (
          <Fragment key={tone}>
            <SideNodeSection
              title={label + "节点"}
              nodes={nodes.filter((n) => n.kind === "operator")}
              tone={tone}
              selectedId={selectedId}
              onSelect={onSelectChange}
            />
            <SideNodeSection
              title={label + "值节点"}
              subtitle="图输入 / 输出 / 权重"
              nodes={nodes.filter((n) => n.kind !== "operator")}
              tone={tone}
              selectedId={selectedId}
              onSelect={onSelectChange}
            />
          </Fragment>
        ))}
      </div>
    </div>
  );
}

const WEIGHT_STATUS_LABEL = {
  added: "新增权重",
  removed: "删除权重",
  changed: "权重变化",
} as const;

function weightShape(weight: WeightTensorView | null): string {
  if (weight === null) return "";
  return `${weight.dataType}[${weight.dims.join(", ")}]`;
}

function weightStatusLabel(weight: WeightDiffView): string {
  if (weight.status === "changed" && weight.verification === "unverified") {
    return "内容未验证";
  }
  return WEIGHT_STATUS_LABEL[weight.status];
}

/** The calculation graph stays readable; parameter changes live here instead. */
function WeightDiffList(props: {
  weights: WeightDiffView[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onSelectConsumer?: (id: string) => void;
}): JSX.Element {
  const { weights, selectedId, onSelect, onSelectConsumer } = props;
  return (
    <ul className="space-y-1">
      {weights.map((weight) => {
        const shape = weightShape(weight.left) || weightShape(weight.right);
        const statusLabel = weightStatusLabel(weight);
        const expanded = selectedId === weight.id;
        return (
          <li
            key={weight.id}
            className="overflow-hidden rounded-md border border-border/70"
          >
            <button
              type="button"
              className="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              aria-expanded={expanded}
              aria-current={expanded}
              onClick={() => onSelect?.(weight.id)}
              title={`${weight.name} · ${statusLabel} · ${shape}`}
            >
              <span className={`diff-${weight.status}`}>
                <DiffMark tone={weight.status} />
              </span>
              <span
                className="min-w-0 flex-1 truncate font-mono text-xs"
                title={weight.name}
              >
                {weight.name}
              </span>
              <span className="shrink-0 text-[10px] text-muted-foreground">
                {statusLabel}
              </span>
            </button>
            {expanded && (
              <div className="space-y-2 border-t border-border/70 bg-surface-muted px-3 py-2 text-[11px]">
                {weight.verification === "unverified" && (
                  <p role="note" className="text-warning">
                    无法读取或解码完整权重内容，已按潜在变化列出。
                  </p>
                )}
                {weight.left && <WeightSide label="左" tensor={weight.left} />}
                {weight.right && (
                  <WeightSide label="右" tensor={weight.right} />
                )}
                {weight.consumers.length > 0 && (
                  <div>
                    <p className="mb-1 text-muted-foreground">消费算子</p>
                    <div className="flex flex-wrap gap-1">
                      {weight.consumers.map((consumer) => (
                        <ConsumerButton
                          key={consumer.node_id}
                          consumer={consumer}
                          onSelect={onSelectConsumer}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function WeightSide({
  label,
  tensor,
}: {
  label: string;
  tensor: WeightTensorView;
}): JSX.Element {
  return (
    <div>
      <p className="break-words font-mono text-foreground">
        <span className="mr-1 text-muted-foreground">{label}</span>
        {weightShape(tensor)}
      </p>
      {tensor.preview !== null && tensor.preview.length > 0 && (
        <p className="mt-0.5 break-all font-mono text-muted-foreground">
          数值 [ {tensor.preview.join(", ")}
          {tensor.hasMore ? ", …" : ""} ]
        </p>
      )}
      {tensor.preview === null && (
        <p className="mt-0.5 text-muted-foreground">未预览内联数值</p>
      )}
    </div>
  );
}

function ConsumerButton(props: {
  consumer: WeightConsumerView;
  onSelect?: (id: string) => void;
}): JSX.Element {
  const { consumer, onSelect } = props;
  return (
    <button
      type="button"
      onClick={() => onSelect?.(consumer.node_id)}
      className="inline-flex items-center gap-1 rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[11px] text-foreground hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      title={`在主图中定位 ${consumer.op_type}`}
    >
      {consumer.op_type}
      <ArrowRight className="size-3" aria-hidden="true" />
    </button>
  );
}

function Stat(props: {
  label: string;
  value: number;
  tone: "same" | "changed" | "added" | "removed";
}): JSX.Element {
  const { label, value, tone } = props;
  const dim = value === 0;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col-reverse items-center gap-0.5",
        dim && "opacity-70",
      )}
    >
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p
        className={cn(
          "max-w-full text-[17px] font-semibold tabular-nums [overflow-wrap:anywhere]",
          TONE_TEXT[tone],
        )}
      >
        {value}
      </p>
    </div>
  );
}

const TONE_TEXT: Record<"same" | "changed" | "added" | "removed", string> = {
  same: "text-muted-foreground",
  changed: "text-warning",
  added: "text-success",
  removed: "text-danger",
};

/**
 * 只在一侧存在的节点列表。
 *
 * 这一类节点没有配对，因此不进 `changes`；但它们是 diff 里最常见、
 * 用户最先想看到的信息，必须单独列出来 —— 否则「新增 3 个」这个计数
 * 点进去什么都看不到。
 */
function SideNodeSection(props: {
  title: string;
  /** 标题后缀说明，用在「值节点」这类需要解释的分组上。 */
  subtitle?: string;
  nodes: SideNode[];
  selectedId?: string | null;
  tone: "added" | "removed";
  onSelect?: (id: string) => void;
}): JSX.Element | null {
  const { title, subtitle, nodes, tone, onSelect } = props;
  if (!nodes.length) return null;
  return (
    <DetailGroup title={title} subtitle={subtitle} count={nodes.length}>
      <ul className="space-y-0.5">
        {nodes.map((node) => (
          <li key={node.id}>
            <button
              type="button"
              aria-current={props.selectedId === node.id}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-xs transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                tone === "added"
                  ? "aria-[current=true]:bg-success-subtle"
                  : "aria-[current=true]:bg-danger-subtle",
              )}
              onClick={() => onSelect?.(node.id)}
              title={`定位到 ${node.label}`}
            >
              <DiffMark tone={tone} />
              <span className="truncate">{node.label}</span>
            </button>
          </li>
        ))}
      </ul>
    </DetailGroup>
  );
}

function PortLine(props: { port: PortChangeView }): JSX.Element {
  const { port } = props;
  return (
    <li className="text-xs">
      <p className="truncate font-mono text-foreground">{port.name}</p>
      <p className="font-mono text-[11px] text-muted-foreground">
        {port.left ?? "（无）"} → {port.right ?? "（无）"}
      </p>
    </li>
  );
}

function DiffMark({ tone }: { tone: "added" | "removed" | "changed" }) {
  const Icon = { added: Plus, removed: Minus, changed: Pencil }[tone];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-full text-white",
        "bg-[var(--diff-color)]",
        `diff-${tone}`,
      )}
    >
      <Icon className="size-2.5 stroke-[3]" />
    </span>
  );
}

function ChangeLine(props: {
  selected: boolean;
  change: NodeChangeView;
  onSelect?: (id: string) => void;
}): JSX.Element {
  const { change, onSelect } = props;
  const boundary = onSelect ? "w-full" : undefined;

  return (
    <button
      type="button"
      className={cn(
        "rounded-md px-2 py-1.5 text-left transition-colors aria-[current=true]:bg-warning-subtle",
        "hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        boundary,
      )}
      aria-current={props.selected}
      onClick={() => onSelect?.(change.id)}
      title={MATCH_LABEL[change.method]}
    >
      <p className="flex items-center gap-2 font-mono text-xs text-foreground">
        <DiffMark tone="changed" />
        {change.left_op}
        {change.op_type_changed && (
          <>
            <span className="mx-1 text-muted-foreground">→</span>
            <span className="text-warning">{change.right_op}</span>
          </>
        )}
      </p>
      <p className="ml-6 mt-1 text-[11px] text-muted-foreground">
        配对：{MATCH_LABEL[change.method]}
        {change.attributes.length > 0 &&
          ` · ${change.attributes.length} 个属性变化`}
        {change.inputs.length > 0 && ` · ${change.inputs.length} 个输入变化`}
      </p>
    </button>
  );
}
