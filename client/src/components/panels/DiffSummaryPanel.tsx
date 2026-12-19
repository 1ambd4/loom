import { useMessages } from "@/lib/i18n";
import type { Messages } from "@/lib/messages/zh";
import { Fragment, useMemo } from "react";
import {
  ArrowRight,
  Columns2,
  CheckCircle2,
  Minus,
  Pencil,
  Plus,
  TriangleAlert,
} from "lucide-react";

import { PagedList } from "@/components/panels/PagedList";
import { DetailGroup } from "@/components/panels/DetailGroup";
import { cn } from "@/lib/utils";
import type {
  FunctionDiffView,
  MetaNote,
  NodeChangeView,
  NodeKind,
  PortChangeView,
  DiffSummary,
  ValueSourceView,
  WeightConsumerView,
  WeightDiffView,
  WeightTensorView,
} from "@/types/loom";

/** 只在图的一侧存在的节点（新增或删除）。 */
export interface SideNode {
  id: string;
  label: string;
  /**
   * 节点角色。
   *
   * 算子节点与伪节点({diff.valueTypes})要分开列：它们对面那组计数
   * 本来就是分开的（`added` vs `added_values`），列表混在一起读起来
   * 就成了「新增 6，点开却是 18 条」。
   */
  kind: NodeKind;
}

const NO_NODES: SideNode[] = [];
const NO_WEIGHTS: WeightDiffView[] = [];
const NO_FUNCTIONS: FunctionDiffView[] = [];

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
  functions?: FunctionDiffView[];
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
  const { diff } = useMessages();
  const {
    summary,
    changes,
    added = NO_NODES,
    removed = NO_NODES,
    weights = NO_WEIGHTS,
    functions = NO_FUNCTIONS,
    onSelectChange,
    onSelectWeight,
    onSelectConsumer,
    selectedId,
    expandedWeightId,
    className,
  } = props;
  const [verifiedWeights, unverifiedWeights] = useMemo(
    () => [
      weights.filter((weight) => weight.verification !== "unverified"),
      weights.filter((weight) => weight.verification === "unverified"),
    ],
    [weights],
  );
  const incomplete =
    summary.uncompared.length > 0 ||
    unverifiedWeights.length > 0 ||
    verifiedWeights.some((weight) => weight.verification === "partial") ||
    summary.graph_issues > 0;
  const ports = useMemo(
    () => [
      ...summary.inputs.map((value) => ({
        id: "in:" + value.name,
        value,
        input: true,
      })),
      ...summary.outputs.map((value) => ({
        id: "out:" + value.name,
        value,
        input: false,
      })),
    ],
    [summary.inputs, summary.outputs],
  );
  // 别在这里判断「什么算算子」：`kind` 是后端给的，这里只按它分组。
  const groups = useMemo(
    () =>
      (
        [
          { tone: "added", nodes: added },
          { tone: "removed", nodes: removed },
        ] as const
      ).map(({ tone, nodes }) => ({
        tone,
        operators: nodes.filter((n) => n.kind === "operator"),
        values: nodes.filter((n) => n.kind !== "operator"),
      })),
    [added, removed],
  );
  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="border-b border-border px-4 py-4">
          <h2 className="mb-3 flex items-center gap-2.5 text-base font-semibold">
            <span className="flex size-8 items-center justify-center rounded-md bg-info-subtle text-info">
              <Columns2 className="size-[18px]" />
            </span>
            {diff.overview}
          </h2>
          {incomplete && (
            <div
              role="status"
              className="mb-3 rounded-lg bg-warning-subtle px-3 py-2 text-xs text-foreground"
            >
              <p className="flex items-center gap-2 font-medium">
                <TriangleAlert
                  className="size-4 shrink-0 text-warning"
                  aria-hidden
                />
                {diff.incomplete}
              </p>
              {summary.graph_issues > 0 && (
                <p className="mt-1">{diff.graphIssues(summary.graph_issues)}</p>
              )}
            </div>
          )}
          {summary.empty && !incomplete ? (
            <div className="flex items-center gap-2 rounded-lg bg-success-subtle px-3 py-2">
              <CheckCircle2 className="size-4 shrink-0 text-success" />
              <p className="text-xs font-medium text-foreground">
                {diff.identical}
              </p>
            </div>
          ) : (
            <>
              <p className="mb-1.5 text-xs font-medium">
                {diff.operatorStructure}
              </p>
              <div className="grid grid-cols-4 divide-x divide-border rounded-md border border-border bg-card py-2.5">
                <Stat
                  label={diff.changed}
                  value={summary.changed}
                  tone="changed"
                />
                <Stat label={diff.added} value={summary.added} tone="added" />
                <Stat
                  label={diff.removed}
                  value={summary.removed}
                  tone="removed"
                />
                <Stat label={diff.same} value={summary.same} tone="same" />
              </div>
              {(summary.added_values > 0 || summary.removed_values > 0) && (
                <p className="mt-2 rounded-md bg-surface-muted px-2.5 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
                  {diff.valueChanges}
                  {summary.removed_values > 0 &&
                    `${diff.removed} ${summary.removed_values}`}
                  {summary.removed_values > 0 &&
                    summary.added_values > 0 &&
                    " · "}
                  {summary.added_values > 0 &&
                    `${diff.added} ${summary.added_values}`}
                  <span className="ml-1">({diff.valueTypes})</span>
                </p>
              )}
            </>
          )}
        </section>

        <DetailGroup
          title={diff.comparisonScope}
          initiallyOpen={summary.uncompared.length > 0}
        >
          <p className="text-xs text-muted-foreground">{diff.comparedScope}</p>
          {summary.uncompared.length > 0 && (
            <>
              <p className="mt-2 text-xs font-medium">{diff.uncomparedScope}</p>
              <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
                {summary.uncompared.map(({ kind, left, right }) => (
                  <li key={kind}>
                    {diff.uncomparedKinds[kind]} ·{" "}
                    {diff.uncomparedSides(left, right)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </DetailGroup>

        {functions.length > 0 && (
          <DetailGroup title={diff.functionChanges} count={functions.length}>
            <PagedList
              label={diff.functionChanges}
              items={functions}
              rowKey={({ domain, name, overload }) =>
                JSON.stringify([domain, name, overload])
              }
              className="space-y-1"
              render={({ domain, name, overload, status }) => (
                <p className="flex items-start gap-2 text-xs">
                  <DiffMark tone={status} />
                  <span className="min-w-0 flex-1 break-words font-mono">
                    {domain}::{name}
                    {overload && " (" + overload + ")"}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {diff[status]}
                  </span>
                </p>
              )}
            />
          </DetailGroup>
        )}

        {verifiedWeights.length > 0 && (
          <DetailGroup title={diff.weights} count={verifiedWeights.length}>
            <WeightDiffList
              weights={verifiedWeights}
              label={diff.weights}
              selectedId={expandedWeightId}
              onSelect={onSelectWeight}
              onSelectConsumer={onSelectConsumer}
            />
          </DetailGroup>
        )}

        {unverifiedWeights.length > 0 && (
          <DetailGroup
            title={diff.unverifiedWeights}
            count={unverifiedWeights.length}
          >
            <WeightDiffList
              weights={unverifiedWeights}
              label={diff.unverifiedWeights}
              selectedId={expandedWeightId}
              onSelect={onSelectWeight}
              onSelectConsumer={onSelectConsumer}
            />
          </DetailGroup>
        )}

        {summary.meta_notes.length > 0 && (
          <DetailGroup title={diff.metadata} count={summary.meta_notes.length}>
            <PagedList
              label={diff.metadata}
              items={summary.meta_notes}
              rowKey={(note) => JSON.stringify([note.kind, note.name])}
              className="space-y-1"
              render={(note) => (
                <p className="break-words text-xs text-muted-foreground">
                  {formatMetaNote(note, diff)}
                </p>
              )}
            />
          </DetailGroup>
        )}

        {ports.length > 0 && (
          <DetailGroup title={diff.graphPorts} count={ports.length}>
            <PagedList
              label={diff.graphPorts}
              items={ports}
              rowKey={(port) => port.id}
              className="space-y-1.5"
              render={({ value, input }) => (
                <PortLine
                  port={value}
                  kind={input ? diff.graphInput : diff.graphOutput}
                />
              )}
            />
          </DetailGroup>
        )}

        <DetailGroup title={diff.nodeChanges} count={changes.length}>
          {changes.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {diff.noNodeChanges}
            </p>
          ) : (
            <PagedList
              label={diff.nodeChanges}
              items={changes}
              rowKey={(change) => change.id}
              className="space-y-1"
              render={(change) => (
                <ChangeLine
                  change={change}
                  selected={selectedId === change.id}
                  onSelect={onSelectChange}
                />
              )}
            />
          )}
        </DetailGroup>

        {groups.map(({ tone, operators, values }) => (
          <Fragment key={tone}>
            <SideNodeSection
              title={tone === "added" ? diff.addedNodes : diff.removedNodes}
              nodes={operators}
              tone={tone}
              selectedId={selectedId}
              onSelect={onSelectChange}
            />
            <SideNodeSection
              title={tone === "added" ? diff.addedValues : diff.removedValues}
              subtitle={diff.valueTypes}
              nodes={values}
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

function formatMetaNote(note: MetaNote, diff: Messages["diff"]): string {
  const { kind, name, left, right } = note;
  const field =
    kind === "ir_version"
      ? diff.irVersion
      : kind === "opset"
        ? diff.opsetVersion
        : kind;
  const fieldName = kind === "opset" ? diff.opset : field;
  if (left === null)
    return right === null ? "" : diff.metadataRight(fieldName, name, right);
  if (right === null) return diff.metadataLeft(fieldName, name, left);
  return diff.metadataChanged(field, name, left, right);
}

function weightShape(weight: WeightTensorView | null): string {
  if (weight === null) return "";
  return `${weight.dataType}[${weight.dims.join(", ")}]`;
}

function weightStatusLabel(
  weight: WeightDiffView,
  diff: Messages["diff"],
): string {
  if (weight.status === "changed" && weight.verification === "unverified") {
    return diff.unverified;
  }
  if (weight.verification === "partial") return diff.partialWeight;
  return {
    added: diff.addedWeight,
    removed: diff.removedWeight,
    changed: diff.changedWeight,
  }[weight.status];
}

/** The calculation graph stays readable; parameter changes live here instead. */
function WeightDiffList(props: {
  weights: WeightDiffView[];
  label: string;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onSelectConsumer?: (id: string) => void;
}): JSX.Element {
  const { diff } = useMessages();
  const { weights, label, selectedId, onSelect, onSelectConsumer } = props;
  return (
    <PagedList
      label={label}
      items={weights}
      rowKey={(weight) => weight.id}
      className="space-y-1"
      render={(weight) => {
        const shape = weightShape(weight.left) || weightShape(weight.right);
        const statusLabel = weightStatusLabel(weight, diff);
        const expanded = selectedId === weight.id;
        return (
          <div className="overflow-hidden rounded-md border border-border/70">
            <button
              type="button"
              className="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              aria-expanded={expanded}
              aria-current={expanded}
              onClick={() => onSelect?.(weight.id)}
              title={`${weight.name} · ${statusLabel} · ${shape}`}
            >
              {weight.verification === "unverified" ? (
                <TriangleAlert
                  className="size-4 shrink-0 text-warning"
                  aria-hidden
                />
              ) : (
                <DiffMark tone={weight.status} />
              )}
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
                {weight.unverified_sparse_parts.length > 0 ? (
                  <p role="note" className="text-warning">
                    {weight.unverified_sparse_parts
                      .map((part) => diff.unverifiedSparseParts[part])
                      .join(" · ")}
                  </p>
                ) : (
                  weight.verification === "unverified" && (
                    <p role="note" className="text-warning">
                      {diff.unverifiedHint}
                    </p>
                  )
                )}
                {weight.sparse_changes.length > 0 && (
                  <p>
                    {weight.sparse_changes
                      .map((part) => diff.sparseChanges[part])
                      .join(" · ")}
                  </p>
                )}
                {weight.left && (
                  <WeightSide label={diff.left} tensor={weight.left} />
                )}
                {weight.right && (
                  <WeightSide label={diff.right} tensor={weight.right} />
                )}
                {weight.consumers.length > 0 && (
                  <div>
                    <p className="mb-1 text-muted-foreground">
                      {diff.consumers}
                    </p>
                    <PagedList
                      label={diff.consumers}
                      items={weight.consumers}
                      rowKey={(consumer) => consumer.node_id}
                      className="flex flex-wrap gap-1"
                      render={(consumer) => (
                        <ConsumerButton
                          consumer={consumer}
                          onSelect={onSelectConsumer}
                        />
                      )}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        );
      }}
    />
  );
}

function WeightSide({
  label,
  tensor,
}: {
  label: string;
  tensor: WeightTensorView;
}): JSX.Element {
  const { diff } = useMessages();
  return (
    <div>
      <p className="break-words font-mono text-foreground">
        <span className="mr-1 text-muted-foreground">{label}</span>
        {weightShape(tensor)}
        {tensor.sparse && (
          <span className="ml-1 text-muted-foreground">
            ({diff.sparseWeight})
          </span>
        )}
      </p>
      {tensor.preview !== null && tensor.preview.length > 0 && (
        <p className="mt-0.5 break-all font-mono text-muted-foreground">
          {tensor.sparse ? diff.sparseValues : diff.values} [{" "}
          {tensor.preview.join(", ")}
          {tensor.hasMore ? ", …" : ""} ]
        </p>
      )}
      {tensor.preview === null && (
        <p className="mt-0.5 text-muted-foreground">{diff.noInlineValues}</p>
      )}
    </div>
  );
}

function ConsumerButton(props: {
  consumer: WeightConsumerView;
  onSelect?: (id: string) => void;
}): JSX.Element {
  const { diff } = useMessages();
  const { consumer, onSelect } = props;
  return (
    <button
      type="button"
      onClick={() => onSelect?.(consumer.node_id)}
      className="inline-flex items-center gap-1 rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[11px] text-foreground hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      title={diff.locateOperator(consumer.op_type)}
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
  const { diff } = useMessages();
  const { title, subtitle, nodes, tone, onSelect } = props;
  if (!nodes.length) return null;
  return (
    <DetailGroup title={title} subtitle={subtitle} count={nodes.length}>
      <PagedList
        label={title}
        items={nodes}
        rowKey={(node) => node.id}
        className="space-y-0.5"
        render={(node) => (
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
            title={diff.locateNode(node.label)}
          >
            <DiffMark tone={tone} />
            <span className="truncate">{node.label}</span>
          </button>
        )}
      />
    </DetailGroup>
  );
}

function PortLine(props: { port: PortChangeView; kind: string }): JSX.Element {
  const { diff } = useMessages();
  const { port, kind } = props;
  return (
    <div className="text-xs">
      <p className="break-all">
        <span className="mr-1.5 text-muted-foreground">{kind}</span>
        <span className="font-mono text-foreground">{port.name}</span>
      </p>
      {(port.left !== port.right || !port.source) && (
        <p className="font-mono text-[11px] text-muted-foreground">
          {port.left ?? diff.none} → {port.right ?? diff.none}
        </p>
      )}
      {port.source && <SourceLine label={diff.portSource} {...port.source} />}
    </div>
  );
}

function sourceLabel(
  source: ValueSourceView | null,
  diff: Messages["diff"],
): string {
  if (!source) return diff.none;
  if (source.kind === "produced") {
    const slot =
      source.output_slot === null
        ? ""
        : ` · ${diff.outputSlot(source.output_slot + 1)}`;
    return `${source.node}${slot}: ${source.name}`;
  }
  const kind = {
    graph_input: diff.graphInput,
    initializer: diff.initializer,
    outer_scope: diff.outerScope,
    missing: diff.missingSource,
  }[source.kind];
  return `${kind}: ${source.name}`;
}

function SourceLine({
  label,
  left,
  right,
}: {
  label: string;
  left: ValueSourceView | null;
  right: ValueSourceView | null;
}): JSX.Element {
  const { diff } = useMessages();
  return (
    <span className="block text-[11px] text-muted-foreground">
      <span className="mr-1.5 font-medium">{label}</span>
      <span className="font-mono [overflow-wrap:anywhere]">
        {sourceLabel(left, diff)} → {sourceLabel(right, diff)}
      </span>
    </span>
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
  const { diff } = useMessages();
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
      title={diff[change.method]}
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
        {diff.match} {diff[change.method]}
        {change.attributes.length > 0 &&
          ` · ${diff.attributeChanges(change.attributes.length)}`}
        {change.inputs.length > 0 &&
          ` · ${diff.inputChanges(change.inputs.length)}`}
      </p>
      {change.inputs.length > 0 && (
        <span className="ml-6 mt-1 block space-y-1">
          {change.inputs.map(({ slot, left, right }) => (
            <SourceLine
              key={slot}
              label={diff.inputSlot(slot + 1)}
              left={left}
              right={right}
            />
          ))}
        </span>
      )}
    </button>
  );
}
