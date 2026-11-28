import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";
import { validateFields, type FieldsLike } from "./validate";

const FIELDS = actionFields<typeof Actions>();

// Mutations whose failure is already rendered inline next to their button
// (via mutation.error) get an onError so the SDK does not ALSO surface the
// same failure as a bottom-of-page notice.
const inlineError = { onError: () => undefined };

type Summary = ApiResponse<typeof api, "listListings">["listings"][number];
type Detail = ApiResponse<typeof api, "getListing">;
type Fields = FieldsLike;
type ImageSlot = Detail["images"][number];

const SLOTS = ["MAIN", "PT01", "PT02", "PT03", "PT04", "PT05", "PT06", "PT07", "PT08"] as const;

const SYNC_LABEL: Record<string, string> = {
  local: "本地",
  draft: "未确认修改",
  ready: "已确认 · 待提交",
};

function syncChipClass(s: string) {
  if (s === "ready") return "bg-[var(--accent)] text-white";
  if (s === "draft") return "bg-[var(--warn)] text-white";
  return "bg-[var(--border)] text-[var(--text)]";
}

function fmtTime(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// App shell
// ---------------------------------------------------------------------------

export function App() {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "draft" | "issues" | "ready">("all");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [showBulk, setShowBulk] = useState(false);
  const [bulkAiFirst, setBulkAiFirst] = useState(false);
  const [batchRefreshIds, setBatchRefreshIds] = useState<number[] | null>(null);
  const [batchSubmitIds, setBatchSubmitIds] = useState<number[] | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const queryClient = useQueryClient();

  const list = useQuery({
    queryKey: ["listings", { query }],
    queryFn: () => api.listListings({ query, limit: 300 }),
  });
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.getSettings({}),
  });

  const listings = useMemo(() => {
    const all = list.data?.listings ?? [];
    if (filter === "draft") return all.filter((l) => l.hasDraft || l.syncStatus === "draft");
    if (filter === "issues") return all.filter((l) => l.issues.length > 0);
    if (filter === "ready") return all.filter((l) => l.syncStatus === "ready");
    return all;
  }, [list.data, filter]);

  const stats = useMemo(() => {
    const all = list.data?.listings ?? [];
    return {
      total: list.data?.total ?? 0,
      issues: all.filter((l) => l.issues.length > 0).length,
      drafts: all.filter((l) => l.hasDraft).length,
      ready: all.filter((l) => l.syncStatus === "ready").length,
    };
  }, [list.data]);

  const exportMut = useMutation({
    mutationFn: async () => api.exportListings({}),
    onSuccess: (data) => {
      const blob = new Blob([JSON.stringify(data.items, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `haul-erp-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    },
  });

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ["listings"] });
    queryClient.invalidateQueries({ queryKey: ["listing"] });
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <header className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--bg)] pt-safe">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-3 py-2">
          <input
            aria-label="搜索 ASIN、SKU、款号、颜色或标题"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索 ASIN / SKU / 款号 / 颜色"
            className="min-w-40 flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
          />
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="rounded-[var(--radius)] bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-white"
          >
            新增 ASIN
          </button>
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
          >
            批量导入
          </button>
          <button
            type="button"
            disabled={exportMut.isPending}
            onClick={() => exportMut.mutate()}
            className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
          >
            导出 JSON
          </button>
          <button
            type="button"
            onClick={() => setShowSettings(true)}
            className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
          >
            亚马逊连接
          </button>
        </div>
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-3 pb-2">
          {(
            [
              ["all", `全部 ${stats.total}`],
              ["issues", `有问题 ${stats.issues}`],
              ["draft", `待确认 ${stats.drafts}`],
              ["ready", `已确认 ${stats.ready}`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              aria-pressed={filter === key}
              className={`rounded-full px-3 py-1 text-xs font-medium ${
                filter === key
                  ? "bg-[var(--accent)] text-white"
                  : "bg-[var(--surface)] text-[var(--dim)] border border-[var(--border)]"
              }`}
            >
              {label}
            </button>
          ))}
          {list.data && list.data.listings.length > 0 && selectedId == null && (
            <button
              type="button"
              onClick={() => setBatchRefreshIds(list.data.listings.map((l) => l.id))}
              className="rounded-full border border-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--accent)]"
            >
              从亚马逊刷新全部（{list.data.listings.length}）
            </button>
          )}
          {settings.data && !settings.data.spApiConnected && (
            <span className="text-xs text-[var(--warn)]">
              SP-API 未连接：到「亚马逊连接」填入凭据并测试通过后才会显示已连接
            </span>
          )}
          {settings.data?.spApiConnected && (
            <span className="text-xs font-medium text-[var(--accent)]">SP-API 已连接</span>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-3 pb-10 pt-3">
        {selectedId == null && batchSubmitIds != null ? (
          <BatchSubmitPanel
            ids={batchSubmitIds}
            onClose={() => setBatchSubmitIds(null)}
            onDone={() => {
              setBatchSubmitIds(null);
              setSelectedIds(new Set());
              invalidateAll();
            }}
          />
        ) : selectedId == null && batchRefreshIds != null ? (
          <BatchRefreshPanel
            ids={batchRefreshIds}
            connected={settings.data?.spApiConnected ?? false}
            onClose={() => setBatchRefreshIds(null)}
            onDone={() => {
              setBatchRefreshIds(null);
              setSelectedIds(new Set());
              invalidateAll();
            }}
          />
        ) : selectedId == null && showBulk ? (
          <BulkEditPanel
            ids={[...selectedIds]}
            aiFirst={bulkAiFirst}
            onClose={() => {
              setShowBulk(false);
              setBulkAiFirst(false);
            }}
            onDone={() => {
              setShowBulk(false);
              setBulkAiFirst(false);
              setSelectedIds(new Set());
              invalidateAll();
            }}
          />
        ) : selectedId == null ? (
          <>
            <div
              className={`mb-3 flex flex-wrap items-center gap-2 rounded-[var(--radius)] border bg-[var(--surface)] px-3 py-2 ${
                selectedIds.size > 0 ? "border-[var(--accent)]" : "border-[var(--border)]"
              }`}
            >
              <span className="text-sm font-medium">
                {selectedIds.size > 0 ? `已选 ${selectedIds.size} 个商品` : "未选择商品"}
              </span>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => {
                  setBulkAiFirst(false);
                  setShowBulk(true);
                }}
                className="rounded-[var(--radius)] bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40"
              >
                批量修改
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => {
                  setBulkAiFirst(true);
                  setShowBulk(true);
                }}
                className="rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40"
              >
                AI 批量优化
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => setBatchRefreshIds([...selectedIds])}
                className="rounded-[var(--radius)] border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)] disabled:opacity-40"
              >
                从亚马逊批量刷新
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => setBatchSubmitIds([...selectedIds])}
                className="rounded-[var(--radius)] border border-[var(--danger)] px-3 py-1.5 text-sm font-medium text-[var(--danger)] disabled:opacity-40"
              >
                提交到亚马逊
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = new Set(selectedIds);
                  for (const l of listings) next.add(l.id);
                  setSelectedIds(next);
                }}
                className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-1.5 text-sm"
              >
                全选当前列表（{listings.length}）
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => setSelectedIds(new Set())}
                className="rounded-[var(--radius)] px-3 py-1.5 text-sm text-[var(--dim)] disabled:opacity-40"
              >
                清空选择
              </button>
              <span className="text-xs text-[var(--dim)]">
                {selectedIds.size > 0
                  ? "「批量修改」手工一次改一个字段，先预览再发布；「AI 批量优化」不用手工改，AI 逐个读每个商品的全部信息生成优化草稿；「批量刷新」逐个从亚马逊拉回最新信息；「提交到亚马逊」把已标记待提交的商品真正推送到亚马逊（先预览再逐个提交）。"
                  : "先勾选商品（每行左侧的方框，或父体行的方框整组勾选），再点「批量修改」「AI 批量优化」「批量刷新」或「提交到亚马逊」；也可以先用上方搜索按款号 / 颜色筛出要改的那批再全选。"}
              </span>
            </div>
            <ListingList
              listings={listings}
              loading={list.isPending}
              error={list.error ? String(list.error) : null}
              searching={query.trim() !== ""}
              onSelect={setSelectedId}
              selectedIds={selectedIds}
              onToggle={(id) => {
                setSelectedIds((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                });
              }}
              onToggleMany={(ids, on) => {
                setSelectedIds((prev) => {
                  const next = new Set(prev);
                  for (const id of ids) {
                    if (on) next.add(id);
                    else next.delete(id);
                  }
                  return next;
                });
              }}
            />
          </>
        ) : (
          <ListingDetail
            key={selectedId}
            id={selectedId}
            onBack={() => {
              setSelectedId(null);
              invalidateAll();
            }}
          />
        )}
      </main>

      {showAdd && (
        <AddModal
          onClose={() => setShowAdd(false)}
          onCreated={(id) => {
            setShowAdd(false);
            invalidateAll();
            setSelectedId(id);
          }}
        />
      )}
      {showImport && (
        <ImportModal
          onClose={() => setShowImport(false)}
          onDone={() => {
            setShowImport(false);
            invalidateAll();
          }}
        />
      )}
      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Listing list
// ---------------------------------------------------------------------------

function baseTitleOf(l: Summary): string {
  const suffix = `, ${l.model} (${l.color})`;
  if (l.model && l.color && l.title.endsWith(suffix))
    return l.title.slice(0, -suffix.length);
  return l.title;
}

type ListingGroup = {
  key: string;
  model: string;
  children: Summary[];
};

function groupListings(listings: Summary[]): ListingGroup[] {
  const byModel = new Map<string, Summary[]>();
  for (const l of listings) {
    const key = l.model.trim();
    const arr = byModel.get(key);
    if (arr) arr.push(l);
    else byModel.set(key, [l]);
  }
  const groups: ListingGroup[] = [];
  for (const [model, children] of byModel) {
    const sorted = [...children].sort((a, b) =>
      (a.color || a.sku).localeCompare(b.color || b.sku, "en", { numeric: true }),
    );
    groups.push({ key: model || "__nomodel__", model, children: sorted });
  }
  // Multi-child parents first (by how recently any child changed), then
  // single listings, keeping the incoming order inside each part.
  const firstIndex = new Map(groups.map((g, i) => [g.key, i]));
  return groups.sort((a, b) => {
    const aMulti = a.children.length > 1 ? 0 : 1;
    const bMulti = b.children.length > 1 ? 0 : 1;
    if (aMulti !== bMulti) return aMulti - bMulti;
    return (firstIndex.get(a.key) ?? 0) - (firstIndex.get(b.key) ?? 0);
  });
}

function ListingList({
  listings,
  loading,
  error,
  searching,
  onSelect,
  selectedIds,
  onToggle,
  onToggleMany,
}: {
  listings: Summary[];
  loading: boolean;
  error: string | null;
  searching: boolean;
  onSelect: (id: number) => void;
  selectedIds: Set<number>;
  onToggle: (id: number) => void;
  onToggleMany: (ids: number[], on: boolean) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const groups = useMemo(() => groupListings(listings), [listings]);
  const multiGroups = groups.filter((g) => g.children.length > 1);

  if (loading) return <p className="py-10 text-center text-sm text-[var(--dim)]">加载中…</p>;
  if (error)
    return (
      <p className="py-10 text-center text-sm text-[var(--danger)]">加载失败：{error}</p>
    );
  if (listings.length === 0)
    return (
      <div className="py-14 text-center">
        <p className="text-base font-medium">还没有商品</p>
        <p className="mx-auto mt-2 max-w-md text-sm text-[var(--dim)]">
          点右上角「新增 ASIN」逐个添加，或用「批量导入」把已有的 SKU
          清单（JSON / CSV）一次导进来。导入后就能编辑文字、查看图片，并让 AI 读取全部信息做优化。
        </p>
      </div>
    );
  const renderRow = (l: Summary, child: boolean) => (
    <li key={l.id} className={`flex items-stretch ${child ? "bg-[var(--bg)]" : ""}`}>
      <label className={`flex shrink-0 cursor-pointer items-center pr-1 ${child ? "pl-8" : "pl-3"}`}>
        <input
          type="checkbox"
          aria-label={`勾选 ${l.asin} 用于批量操作`}
          checked={selectedIds.has(l.id)}
          onChange={() => onToggle(l.id)}
          className="h-5 w-5 accent-[var(--accent)]"
        />
      </label>
      <button
        type="button"
        onClick={() => onSelect(l.id)}
        className="flex min-w-0 flex-1 items-center gap-3 px-2 py-2.5 text-left"
        aria-label={`打开 ${l.asin} ${l.sku}`}
      >
        <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded border border-[var(--border)] bg-white">
          {l.mainImageUrl ? (
            <img src={l.mainImageUrl} alt="" className="h-full w-full object-contain" />
          ) : (
            <span className="text-[10px] text-[var(--dim)]">无主图</span>
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            {child && (
              <span className="rounded bg-[var(--border)] px-1.5 py-0.5 text-[11px] font-medium">
                子体{l.color ? ` · ${l.color}` : ""}
              </span>
            )}
            <span className="font-mono text-sm font-semibold">{l.sku || l.asin}</span>
            <span className="font-mono text-xs text-[var(--dim)]">{l.asin}</span>
            {l.model && <span className="text-xs text-[var(--dim)]">款号 {l.model}</span>}
            {l.color && <span className="text-xs text-[var(--dim)]">{l.color}</span>}
            {l.price != null && (
              <span className="text-xs text-[var(--dim)]">
                {l.currency} {l.price.toFixed(2)}
              </span>
            )}
          </span>
          <span className="mt-0.5 block truncate text-sm">{l.title || "（无标题）"}</span>
          <span className="mt-0.5 flex flex-wrap gap-1">
            <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${syncChipClass(l.syncStatus)}`}>
              {SYNC_LABEL[l.syncStatus] ?? l.syncStatus}
            </span>
            {l.hasDraft && (
              <span className="rounded bg-[var(--warn)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                有待确认草稿
              </span>
            )}
            {l.submissionStatus && (
              <span
                className={`rounded px-1.5 py-0.5 text-[11px] font-medium text-white ${
                  l.submissionStatus === "ACCEPTED"
                    ? "bg-[var(--accent)]"
                    : l.submissionStatus === "FAILED"
                      ? "bg-[var(--danger)]"
                      : "bg-[var(--warn)]"
                }`}
              >
                已提交 · {l.submissionStatus}
                {l.submittedAt ? ` · ${fmtTime(l.submittedAt)}` : ""}
              </span>
            )}
            {l.issues.length > 0 && (
              <span className="rounded bg-[var(--danger)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                {l.issues.length} 个问题
              </span>
            )}
            <span className="px-1 py-0.5 text-[11px] text-[var(--dim)]">
              图片 {l.imageCount}/9 · {fmtTime(l.updatedAt)}
            </span>
          </span>
        </span>
      </button>
    </li>
  );

  const renderParent = (g: ListingGroup) => {
    const first = g.children[0];
    if (!first) return null;
    const isCollapsed = collapsed.has(g.key) && !searching;
    const childIds = g.children.map((c) => c.id);
    const selectedCount = childIds.filter((id) => selectedIds.has(id)).length;
    const allSelected = selectedCount === childIds.length;
    const issueCount = g.children.reduce((n, c) => n + c.issues.length, 0);
    const draftCount = g.children.filter((c) => c.hasDraft).length;
    const colors = g.children.map((c) => c.color).filter(Boolean);
    return (
      <li key={g.key} className="bg-[var(--surface)]">
        <div className="flex items-stretch">
          <label className="flex shrink-0 cursor-pointer items-center pl-3 pr-1">
            <input
              type="checkbox"
              aria-label={`勾选父体款号 ${g.model} 的全部 ${g.children.length} 个子体`}
              checked={allSelected}
              ref={(el) => {
                if (el) el.indeterminate = selectedCount > 0 && !allSelected;
              }}
              onChange={() => onToggleMany(childIds, !allSelected)}
              className="h-5 w-5 accent-[var(--accent)]"
            />
          </label>
          <button
            type="button"
            onClick={() =>
              setCollapsed((prev) => {
                const next = new Set(prev);
                if (next.has(g.key)) next.delete(g.key);
                else next.add(g.key);
                return next;
              })
            }
            aria-expanded={!isCollapsed}
            aria-label={`${isCollapsed ? "展开" : "收起"}父体款号 ${g.model} 的子体`}
            className="flex min-w-0 flex-1 items-center gap-3 px-2 py-2.5 text-left"
          >
            <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded border border-[var(--border)] bg-white">
              {first.mainImageUrl ? (
                <img src={first.mainImageUrl} alt="" className="h-full w-full object-contain" />
              ) : (
                <span className="text-[10px] text-[var(--dim)]">无主图</span>
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="rounded bg-[var(--accent)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                  父体
                </span>
                <span className="font-mono text-sm font-semibold">款号 {g.model}</span>
                <span className="text-xs text-[var(--dim)]">{g.children.length} 个子体</span>
                {selectedCount > 0 && (
                  <span className="text-xs font-medium text-[var(--accent)]">
                    已选 {selectedCount}/{g.children.length}
                  </span>
                )}
              </span>
              <span className="mt-0.5 block truncate text-sm">{baseTitleOf(first) || "（无标题）"}</span>
              <span className="mt-0.5 flex flex-wrap gap-1">
                {colors.slice(0, 8).map((c) => (
                  <span key={c} className="rounded bg-[var(--border)] px-1.5 py-0.5 text-[11px]">
                    {c}
                  </span>
                ))}
                {colors.length > 8 && (
                  <span className="px-1 py-0.5 text-[11px] text-[var(--dim)]">
                    等 {colors.length} 个颜色
                  </span>
                )}
                {draftCount > 0 && (
                  <span className="rounded bg-[var(--warn)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                    {draftCount} 个子体有待确认草稿
                  </span>
                )}
                {issueCount > 0 && (
                  <span className="rounded bg-[var(--danger)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                    子体共 {issueCount} 个问题
                  </span>
                )}
              </span>
            </span>
            <span aria-hidden="true" className="shrink-0 pr-1 text-sm text-[var(--dim)]">
              {isCollapsed ? "▸" : "▾"}
            </span>
          </button>
        </div>
        {!isCollapsed && (
          <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
            {g.children.map((l) => renderRow(l, true))}
          </ul>
        )}
      </li>
    );
  };

  const allCollapsed =
    multiGroups.length > 0 && multiGroups.every((g) => collapsed.has(g.key));

  return (
    <div>
      {multiGroups.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="text-xs text-[var(--dim)]">
            已按款号（父体）分组：{multiGroups.length} 个父体、共{" "}
            {multiGroups.reduce((n, g) => n + g.children.length, 0)}{" "}
            个子体；点父体行展开 / 收起它的子体，勾父体行左侧方框可整组选择。
          </span>
          <span className="flex-1" />
          <button
            type="button"
            disabled={searching}
            onClick={() => setCollapsed(new Set())}
            className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-xs disabled:opacity-40"
          >
            展开全部父体
          </button>
          <button
            type="button"
            disabled={searching}
            onClick={() => setCollapsed(new Set(multiGroups.map((g) => g.key)))}
            className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-xs disabled:opacity-40"
          >
            {allCollapsed ? "已全部收起" : "收起全部父体"}
          </button>
        </div>
      )}
      <ul className="divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
        {groups.map((g) =>
          g.children.length > 1
            ? renderParent(g)
            : g.children.map((l) => renderRow(l, false)),
        )}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Batch refresh from Amazon (Catalog, read-only against Amazon)
// ---------------------------------------------------------------------------

type RefreshResult = ApiResponse<typeof api, "refreshListing">;

function BatchRefreshPanel({
  ids,
  connected,
  onClose,
  onDone,
}: {
  ids: number[];
  connected: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [started, setStarted] = useState(false);
  const [running, setRunning] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [results, setResults] = useState<(RefreshResult & { id: number })[]>([]);
  const cancelRef = useRef(false);
  const startedRef = useRef(false);

  const doneCount = results.length;
  const succeeded = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  const changedCount = results.filter((r) => r.ok && r.changedFields.length > 0).length;
  const finished = started && !running;

  const start = async () => {
    if (startedRef.current) return;
    startedRef.current = true;
    setStarted(true);
    setRunning(true);
    cancelRef.current = false;
    setCancelled(false);
    for (const id of ids) {
      if (cancelRef.current) break;
      try {
        const res = await api.refreshListing({ id });
        setResults((prev) => [...prev, { ...res, id }]);
      } catch (e) {
        setResults((prev) => [
          ...prev,
          {
            id,
            ok: false,
            error: String(e),
            asin: "",
            changedFields: [],
            changes: [],
            imageCountBefore: 0,
            imageCountAfter: 0,
            refreshedAt: new Date().toISOString(),
          },
        ]);
      }
    }
    setRunning(false);
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={running ? onClose : onDone}
          className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
        >
          ← 返回列表
        </button>
        <h2 className="text-base font-semibold">从亚马逊批量刷新 · {ids.length} 个商品</h2>
      </div>
      <p className="mb-3 max-w-3xl text-sm text-[var(--dim)]">
        逐个从亚马逊目录拉回每个 ASIN 现在的标题、长描述、五点、搜索词和全部图片（主图 +
        附图，取最大尺寸），覆盖 ERP 里导入时的旧快照。每个商品覆盖前都会先存一份版本备份（备注「从亚马逊刷新前备份」），改错了能在详情页恢复。只读亚马逊，不往亚马逊写任何东西。亚马逊有限速，所以逐个慢慢拉，中途可以取消，已刷完的不会回退。
      </p>
      {!connected && (
        <p className="mb-3 rounded-[var(--radius)] border border-[var(--warn)] bg-[var(--surface)] px-3 py-2 text-sm">
          注意：SP-API
          目前未显示已连接。如果凭据还没在「亚马逊连接」里填好并测试通过，下面每个商品都会刷新失败并给出原因。
        </p>
      )}

      {!started ? (
        <button
          type="button"
          onClick={() => void start()}
          className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white"
        >
          开始刷新（{ids.length} 个）
        </button>
      ) : (
        <section aria-label="批量刷新进度" className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">
              进度 {doneCount}/{ids.length}
              {running && " · 刷新中…"}
              {finished && (cancelled ? " · 已取消" : " · 已完成")}
              ：成功 {succeeded}，有更新 {changedCount}
              {failed > 0 && <span className="text-[var(--danger)]">，失败 {failed}</span>}
            </p>
            {running && (
              <button
                type="button"
                onClick={() => {
                  cancelRef.current = true;
                  setCancelled(true);
                }}
                className="rounded-[var(--radius)] border border-[var(--danger)] px-3 py-1 text-sm text-[var(--danger)]"
              >
                取消剩余
              </button>
            )}
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded bg-[var(--border)]" role="progressbar" aria-valuenow={doneCount} aria-valuemin={0} aria-valuemax={ids.length} aria-label="刷新进度">
            <div
              className="h-full bg-[var(--accent)] transition-all"
              style={{ width: `${ids.length ? (doneCount / ids.length) * 100 : 0}%` }}
            />
          </div>
          {results.length > 0 && (
            <ul className="mt-3 max-h-96 divide-y divide-[var(--border)] overflow-y-auto">
              {[...results].reverse().map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2 py-1.5 text-sm">
                  <span className="font-mono font-semibold">{r.asin || `#${r.id}`}</span>
                  {r.ok ? (
                    r.changedFields.length > 0 ? (
                      <span className="rounded bg-[var(--accent)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                        已更新：{r.changedFields.join("、")} · 图片 {r.imageCountBefore}→{r.imageCountAfter}
                      </span>
                    ) : (
                      <span className="rounded bg-[var(--border)] px-1.5 py-0.5 text-[11px] font-medium">
                        已是最新，无变化
                      </span>
                    )
                  ) : (
                    <span className="text-[var(--danger)]">失败：{r.error}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {finished && (
            <button
              type="button"
              onClick={onDone}
              className="mt-3 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-white"
            >
              完成，返回列表
            </button>
          )}
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Batch submit to Amazon (Listings Items API)
//
// Preview first (previewSubmit never calls Amazon), then submit in small
// batches — default 2 listings back to back, then a 10-second pause
// (about 12 per minute; 200 listings ≈ 17 minutes). Batch size and pause
// are both configurable in the panel. Only listings already marked 待提交
// (ready) are submitted; the server enforces that too.
// ---------------------------------------------------------------------------

type PreviewItem = ApiResponse<typeof api, "previewSubmit">["items"][number];
type SubmitRes = ApiResponse<typeof api, "submitListing">;
type StatusRes = ApiResponse<typeof api, "checkSubmissionStatus">["results"][number];

const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fmtDuration(totalSeconds: number): string {
  if (totalSeconds < 60) return `约 ${Math.round(totalSeconds)} 秒`;
  if (totalSeconds < 3600) return `约 ${Math.round(totalSeconds / 60)} 分钟`;
  return `约 ${(totalSeconds / 3600).toFixed(1)} 小时`;
}

function BatchSubmitPanel({
  ids,
  onClose,
  onDone,
}: {
  ids: number[];
  onClose: () => void;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api.getSettings({}) });
  const pt = settings.data?.productType ?? null;
  const [intervalText, setIntervalText] = useState("10");
  const intervalSeconds = Math.min(
    3600,
    Math.max(0, Math.floor(Number(intervalText) || 0)),
  );
  const [batchText, setBatchText] = useState("2");
  const batchSize = Math.min(50, Math.max(1, Math.floor(Number(batchText) || 1)));
  const [previews, setPreviews] = useState<PreviewItem[] | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [running, setRunning] = useState(false);
  const [started, setStarted] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [results, setResults] = useState<SubmitRes[]>([]);
  const [statuses, setStatuses] = useState<Record<number, StatusRes>>({});
  const [statusBusy, setStatusBusy] = useState(false);
  const cancelRef = useRef(false);
  const startedRef = useRef(false);

  const readyPreviews = (previews ?? []).filter((p) => p.syncStatus === "ready");
  const doneCount = results.length;
  const accepted = results.filter((r) => r.ok && r.status === "ACCEPTED").length;
  const invalid = results.filter((r) => r.ok && r.status !== "ACCEPTED").length;
  const failed = results.filter((r) => !r.ok).length;
  const finished = started && !running;

  const loadPreviews = async () => {
    setPreviewBusy(true);
    setPreviewError("");
    const out: PreviewItem[] = [];
    try {
      for (const id of ids) {
        const res = await api.previewSubmit({ id });
        const item = res.items[0];
        if (item) out.push(item);
      }
      setPreviews(out);
    } catch (e) {
      setPreviewError(String(e));
    }
    setPreviewBusy(false);
  };

  const start = async () => {
    if (startedRef.current) return;
    startedRef.current = true;
    setStarted(true);
    setRunning(true);
    cancelRef.current = false;
    setCancelled(false);
    const targets = readyPreviews;
    for (let i = 0; i < targets.length; i++) {
      const p = targets[i];
      if (!p) continue;
      if (cancelRef.current) break;
      if (i > 0 && i % batchSize === 0 && intervalSeconds > 0) {
        // Pause between batches; check cancel every second so the pause
        // stays cancellable.
        const totalMs = intervalSeconds * 1000;
        let waited = 0;
        while (waited < totalMs && !cancelRef.current) {
          const step = Math.min(1000, totalMs - waited);
          await sleepMs(step);
          waited += step;
        }
        if (cancelRef.current) break;
      }
      try {
        const res = await api.submitListing({ id: p.id });
        setResults((prev) => [...prev, res]);
      } catch (e) {
        setResults((prev) => [
          ...prev,
          {
            ok: false,
            error: String(e),
            id: p.id,
            asin: p.asin,
            sku: p.sku,
            submissionId: null,
            status: null,
            issues: [],
            warnings: [],
            submittedAt: null,
          },
        ]);
      }
    }
    setRunning(false);
    queryClient.invalidateQueries({ queryKey: ["listings"] });
  };

  const checkStatuses = async () => {
    const submittedIds = results.filter((r) => r.submissionId).map((r) => r.id);
    if (submittedIds.length === 0) return;
    setStatusBusy(true);
    try {
      const res = await api.checkSubmissionStatus({ ids: submittedIds });
      const map: Record<number, StatusRes> = {};
      for (const r of res.results) map[r.id] = r;
      setStatuses(map);
      queryClient.invalidateQueries({ queryKey: ["listings"] });
    } catch {
      /* per-listing errors are reported inside the results themselves */
    }
    setStatusBusy(false);
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={running ? onClose : onDone}
          className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
        >
          ← 返回列表
        </button>
        <h2 className="text-base font-semibold">提交到亚马逊 · 已选 {ids.length} 个商品</h2>
      </div>
      <p className="mb-3 max-w-3xl text-sm text-[var(--dim)]">
        这一步会把 ERP 里已保存的内容真正推送到亚马逊（Listings
        接口）：标题、五点、长描述、搜索词按产品类型
        {pt ? ` ${pt.name}` : ""}{" "}
        的格式发出。先生成预览核对每个商品将要发出的请求体和警告，再开始提交。只有已标记「待提交」的商品会被提交，没标记的会跳过。每个商品的提交回执（submissionId、状态、亚马逊返回的问题）都会记在它自己身上，列表和详情页都能看到。
      </p>
      {!pt && (
        <p className="mb-3 rounded-[var(--radius)] border border-[var(--warn)] bg-[var(--surface)] px-3 py-2 text-sm">
          产品类型还没查询：先到「亚马逊连接」里点「查询包的产品类型」，确认包在美国站的产品类型后才能生成预览和提交。
        </p>
      )}
      {pt && (
        <p className="mb-3 text-sm">
          产品类型：<span className="font-mono font-semibold">{pt.name}</span>
          {pt.genericKeywordMaxItems != null && pt.genericKeywordMaxLength != null && (
            <span className="text-[var(--dim)]">
              （搜索词按定义拆分：最多 {pt.genericKeywordMaxItems} 条、每条 ≤
              {pt.genericKeywordMaxLength} 字符）
            </span>
          )}
          {pt.missingRequired.length > 0 && (
            <span className="text-[var(--dim)]">
              ；定义还列有必填属性 {pt.missingRequired.join("、")}，但提交走 PATCH 部分更新、只替换四个文本属性，不校验也不动亚马逊上已有的其他属性，所以不需要带上它们。
            </span>
          )}
        </p>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={previewBusy || !pt || started}
          onClick={() => void loadPreviews()}
          className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {previewBusy ? "生成预览中…" : previews ? "重新生成预览" : "生成提交预览（不调用亚马逊）"}
        </button>
        {previewError && (
          <span className="text-sm text-[var(--danger)]">预览失败：{previewError}</span>
        )}
        {previews && (
          <span className="text-sm text-[var(--dim)]">
            共 {previews.length} 个：已标记待提交 {readyPreviews.length} 个
            {previews.length - readyPreviews.length > 0 &&
              `，未标记 ${previews.length - readyPreviews.length} 个（提交时跳过）`}
          </span>
        )}
      </div>

      {previews && (
        <ul className="mb-3 max-h-80 divide-y divide-[var(--border)] overflow-y-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3">
          {previews.map((p) => (
            <li key={p.id} className="py-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono font-semibold">{p.sku || p.asin}</span>
                <span className="font-mono text-xs text-[var(--dim)]">{p.asin}</span>
                {p.syncStatus === "ready" ? (
                  <span className="rounded bg-[var(--accent)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                    待提交
                  </span>
                ) : (
                  <span className="rounded bg-[var(--border)] px-1.5 py-0.5 text-[11px] font-medium">
                    未标记（{p.syncStatus}），跳过
                  </span>
                )}
              </div>
              {p.warnings.length > 0 && (
                <ul className="mt-1 list-inside list-disc text-xs text-[var(--warn)]">
                  {p.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              {p.body && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-xs text-[var(--accent)]">
                    查看将要发出的 PATCH 请求体
                  </summary>
                  <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded bg-[var(--bg)] p-2 font-mono text-[11px]">
                    {JSON.stringify(p.body, null, 2)}
                  </pre>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}

      {previews && !started && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-[var(--danger)] bg-[var(--surface)] p-3">
          <label className="text-sm">
            每批提交（个）
            <input
              aria-label="每批提交个数"
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              inputMode="numeric"
              className="ml-2 w-16 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-sm"
            />
          </label>
          <label className="text-sm">
            批间隔（秒）
            <input
              aria-label="批间隔秒数"
              value={intervalText}
              onChange={(e) => setIntervalText(e.target.value)}
              inputMode="numeric"
              className="ml-2 w-20 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-sm"
            />
          </label>
          <span className="text-xs text-[var(--dim)]">
            默认每批 {batchSize} 个、间隔 {intervalSeconds} 秒（每分钟约{" "}
            {Math.round((batchSize * 60) / Math.max(intervalSeconds, 1))} 个）：共{" "}
            {Math.ceil(readyPreviews.length / batchSize)} 批，{readyPreviews.length}{" "}
            个光间隔约需{" "}
            {fmtDuration(
              Math.max(0, Math.ceil(readyPreviews.length / batchSize) - 1) *
                intervalSeconds,
            )}
            ，加上每个请求本身的时间。
          </span>
          <button
            type="button"
            disabled={readyPreviews.length === 0}
            onClick={() => void start()}
            className="rounded-[var(--radius)] bg-[var(--danger)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
          >
            开始提交 {readyPreviews.length} 个到亚马逊
          </button>
        </div>
      )}

      {started && (
        <section aria-label="批量提交进度" className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">
              进度 {doneCount}/{readyPreviews.length}
              {running && ` · 提交中（每批 ${batchSize} 个 · 批间隔 ${intervalSeconds} 秒）…`}
              {finished && (cancelled ? " · 已取消" : " · 已完成")}
              ：ACCEPTED {accepted}
              {invalid > 0 && <span className="text-[var(--warn)]">，其他状态 {invalid}</span>}
              {failed > 0 && <span className="text-[var(--danger)]">，失败 {failed}</span>}
            </p>
            {running && (
              <button
                type="button"
                onClick={() => {
                  cancelRef.current = true;
                  setCancelled(true);
                }}
                className="rounded-[var(--radius)] border border-[var(--danger)] px-3 py-1 text-sm text-[var(--danger)]"
              >
                取消剩余
              </button>
            )}
            {finished && results.some((r) => r.submissionId) && (
              <button
                type="button"
                disabled={statusBusy}
                onClick={() => void checkStatuses()}
                className="rounded-[var(--radius)] border border-[var(--accent)] px-3 py-1 text-sm font-medium text-[var(--accent)] disabled:opacity-50"
              >
                {statusBusy ? "查询中…" : "查询全部提交状态"}
              </button>
            )}
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded bg-[var(--border)]" role="progressbar" aria-valuenow={doneCount} aria-valuemin={0} aria-valuemax={readyPreviews.length} aria-label="提交进度">
            <div
              className="h-full bg-[var(--accent)] transition-all"
              style={{ width: `${readyPreviews.length ? (doneCount / readyPreviews.length) * 100 : 0}%` }}
            />
          </div>
          {results.length > 0 && (
            <ul className="mt-3 max-h-96 divide-y divide-[var(--border)] overflow-y-auto">
              {[...results].reverse().map((r) => {
                const st = statuses[r.id];
                return (
                  <li key={r.id} className="py-1.5 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold">{r.sku || r.asin}</span>
                      <span className="font-mono text-xs text-[var(--dim)]">{r.asin}</span>
                      {r.ok ? (
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-medium text-white ${
                            (st?.status ?? r.status) === "ACCEPTED"
                              ? "bg-[var(--accent)]"
                              : "bg-[var(--warn)]"
                          }`}
                        >
                          {st?.status ?? r.status ?? "已提交"}
                        </span>
                      ) : (
                        <span className="rounded bg-[var(--danger)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                          失败
                        </span>
                      )}
                      {r.submissionId && (
                        <span className="font-mono text-[11px] text-[var(--dim)]">
                          {r.submissionId}
                        </span>
                      )}
                    </div>
                    {r.error && <p className="mt-0.5 text-[var(--danger)]">{r.error}</p>}
                    {(st?.issues ?? r.issues).length > 0 && (
                      <ul className="mt-0.5 list-inside list-disc text-xs text-[var(--danger)]">
                        {(st?.issues ?? r.issues).map((iss, i) => (
                          <li key={`${iss.code}-${i}`}>
                            {iss.code ? `${iss.code}：` : ""}
                            {iss.message}
                            {iss.attributeNames.length > 0 &&
                              `（属性：${iss.attributeNames.join("、")}）`}
                          </li>
                        ))}
                      </ul>
                    )}
                    {st?.error && (
                      <p className="mt-0.5 text-xs text-[var(--danger)]">状态查询：{st.error}</p>
                    )}
                    {st?.note && (
                      <p className="mt-0.5 text-xs text-[var(--dim)]">状态查询说明：{st.note}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {finished && (failed > 0 || invalid > 0) && (
            <div className="mt-3 rounded-[var(--radius)] border border-[var(--danger)] px-3 py-2">
              <p className="text-sm font-medium text-[var(--danger)]">
                失败汇总（{failed + invalid} 个，已跳过、不影响其他商品；逐个记在这里，修好后到各自详情页单独重发）
              </p>
              <ul className="mt-1 space-y-1 text-sm">
                {results
                  .filter((r) => !r.ok || (r.status != null && r.status !== "ACCEPTED"))
                  .map((r) => (
                    <li key={r.id}>
                      <span className="font-mono font-semibold">{r.sku || r.asin}</span>
                      <span className="font-mono text-xs text-[var(--dim)]"> {r.asin}</span>
                      ：
                      {r.error ??
                        (statuses[r.id]?.issues ?? r.issues)
                          .map((iss) => (iss.code ? `${iss.code}：${iss.message}` : iss.message))
                          .join("；") ??
                        r.status ??
                        "未知错误"}
                    </li>
                  ))}
              </ul>
            </div>
          )}
          {finished && (
            <button
              type="button"
              onClick={onDone}
              className="mt-3 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-white"
            >
              完成，返回列表
            </button>
          )}
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Bulk edit
// ---------------------------------------------------------------------------

type BulkField = "title" | "highlights" | "description" | "bullets" | "searchTerms" | "price" | "status";
type BulkOperation = "replace" | "set" | "prepend" | "append";
type BulkPreview = ApiResponse<typeof api, "bulkPreview">;
type BulkResult = ApiResponse<typeof api, "bulkApply">;

const BULK_FIELDS: { key: BulkField; label: string; max?: number }[] = [
  { key: "title", label: "标题", max: 75 },
  { key: "highlights", label: "商品亮点", max: 125 },
  { key: "description", label: "长描述" },
  { key: "bullets", label: "五点（一行一条）" },
  { key: "searchTerms", label: "搜索词" },
  { key: "price", label: "售价" },
  { key: "status", label: "在售状态" },
];

type AiBulkRow =
  | { id: number; ok: true; asin: string; sku: string; newTitle: string; rationale: string }
  | { id: number; ok: false; asin: string; error: string };

function BulkEditPanel({
  ids,
  aiFirst,
  onClose,
  onDone,
}: {
  ids: number[];
  aiFirst?: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [field, setField] = useState<BulkField>("title");
  const [operation, setOperation] = useState<BulkOperation>("replace");
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [value, setValue] = useState("");
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const [result, setResult] = useState<(BulkResult & { mode: "draft" | "publish" }) | null>(null);

  const isTextField = field !== "price" && field !== "status";
  const fieldMeta = BULK_FIELDS.find((f) => f.key === field);
  const touch = () => {
    setPreview(null);
    setResult(null);
  };
  const opArgs = { ids, field, operation, find, replace, value };

  const previewMut = useMutation({
    mutationFn: async () => api.bulkPreview(opArgs),
    onSuccess: (res) => {
      setPreview(res);
      setResult(null);
    },
    ...inlineError,
  });
  const applyMut = useMutation({
    mutationFn: async (mode: "draft" | "publish") => api.bulkApply({ ...opArgs, mode }),
    onSuccess: (res, mode) => setResult({ ...res, mode }),
    ...inlineError,
  });

  // --- AI bulk optimize: same per-listing AI pass as the detail page's
  // 「AI 优化（生成草稿）」, run sequentially over the whole selection so the
  // user doesn't have to hand-edit or open each listing one by one. Each
  // success lands as that listing's pending draft; nothing is published.
  const [aiStarted, setAiStarted] = useState(false);
  const [aiRunning, setAiRunning] = useState(false);
  const [aiCancelled, setAiCancelled] = useState(false);
  const [aiRows, setAiRows] = useState<AiBulkRow[]>([]);
  const aiCancelRef = useRef(false);
  const aiStartedRef = useRef(false);
  const aiSectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (aiFirst) aiSectionRef.current?.scrollIntoView({ block: "start" });
  }, [aiFirst]);

  const aiDoneCount = aiRows.length;
  const aiSucceeded = aiRows.filter((r) => r.ok).length;
  const aiFailed = aiRows.filter((r) => !r.ok).length;
  const aiFinished = aiStarted && !aiRunning;

  const startAiBulk = async () => {
    if (aiStartedRef.current) return;
    aiStartedRef.current = true;
    setAiStarted(true);
    setAiRunning(true);
    aiCancelRef.current = false;
    setAiCancelled(false);
    for (const id of ids) {
      if (aiCancelRef.current) break;
      try {
        const res = await api.aiOptimize({ id });
        setAiRows((prev) => [
          ...prev,
          {
            id,
            ok: true as const,
            asin: res.asin,
            sku: res.sku,
            newTitle: res.newTitle,
            rationale: res.rationale,
          },
        ]);
      } catch (e) {
        setAiRows((prev) => [...prev, { id, ok: false as const, asin: "", error: String(e) }]);
      }
    }
    setAiRunning(false);
    queryClient.invalidateQueries({ queryKey: ["listings"] });
  };

  const canPreview =
    ids.length > 0 &&
    (operation === "replace" ? find !== "" : value !== "" || operation === "set");
  const inputCls =
    "mt-0.5 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-sm";

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
        >
          ← 返回列表
        </button>
        <h2 className="text-base font-semibold">批量修改 · 已选 {ids.length} 个商品</h2>
      </div>
      <p className="mb-3 max-w-3xl text-sm text-[var(--dim)]">
        两个用法：不想手工改，就用下面的「AI 批量优化」，AI 逐个读每个商品的全部信息（标题、亮点、长描述、五点、搜索词和图片现状），按你的规则（标题保留款号 ≤75 字符、亮点 ≤125 且不与标题重复核心词、不用促销/主观词）生成优化草稿；要统一改某个字段，用再下面的手工批量修改——一次只改一个字段，先选改法、生成预览，逐行核对改前改后。标题超过 75
        字符、亮点超过 125 字符这类会被校验拦下的行会单独标出，不会生效；其余行可以先存成草稿（到每个商品里确认发布），或直接批量发布——发布前每条都会自动备份到版本历史（备注「批量修改前」），改错了能在详情页逐条恢复。
      </p>

      <section
        ref={aiSectionRef}
        aria-label="AI 批量优化"
        className={`mb-3 rounded-[var(--radius)] border bg-[var(--surface)] p-3 ${
          aiFirst ? "border-[var(--accent)]" : "border-[var(--border)]"
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">AI 批量优化（不用手工改）</h3>
          <span className="rounded bg-[var(--accent)] px-1.5 py-0.5 text-[11px] font-medium text-white">
            已选 {ids.length} 个
          </span>
        </div>
        <p className="mt-1 max-w-3xl text-sm text-[var(--dim)]">
          点开始后，AI 会逐个处理选中的商品，每个生成一份「待确认草稿」（标题、亮点、长描述、五点、搜索词一起优化，并附图片处理建议和改动说明）。草稿不会直接生效：跑完后到列表点开商品，在「待确认草稿」里核对、点「发布草稿」才算数。每个商品要读全部信息再生成，逐个慢慢跑，中途可以取消，已生成的草稿不会丢。
        </p>
        {!aiStarted ? (
          <button
            type="button"
            disabled={ids.length === 0}
            onClick={() => void startAiBulk()}
            className="mt-2 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            让 AI 优化这 {ids.length} 个商品（逐个生成草稿）
          </button>
        ) : (
          <div className="mt-2">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium">
                进度 {aiDoneCount}/{ids.length}
                {aiRunning && " · AI 优化中…"}
                {aiFinished && (aiCancelled ? " · 已取消" : " · 已完成")}
                ：已生成草稿 {aiSucceeded}
                {aiFailed > 0 && <span className="text-[var(--danger)]">，失败 {aiFailed}</span>}
              </p>
              {aiRunning && (
                <button
                  type="button"
                  onClick={() => {
                    aiCancelRef.current = true;
                    setAiCancelled(true);
                  }}
                  className="rounded-[var(--radius)] border border-[var(--danger)] px-3 py-1 text-sm text-[var(--danger)]"
                >
                  取消剩余
                </button>
              )}
            </div>
            <div
              className="mt-2 h-2 overflow-hidden rounded bg-[var(--border)]"
              role="progressbar"
              aria-valuenow={aiDoneCount}
              aria-valuemin={0}
              aria-valuemax={ids.length}
              aria-label="AI 批量优化进度"
            >
              <div
                className="h-full bg-[var(--accent)] transition-all"
                style={{ width: `${ids.length ? (aiDoneCount / ids.length) * 100 : 0}%` }}
              />
            </div>
            {aiRows.length > 0 && (
              <ul className="mt-3 max-h-96 divide-y divide-[var(--border)] overflow-y-auto">
                {[...aiRows].reverse().map((r) => (
                  <li key={r.id} className="py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold">
                        {r.ok ? r.sku || r.asin : r.asin || `#${r.id}`}
                      </span>
                      {r.ok && <span className="font-mono text-xs text-[var(--dim)]">{r.asin}</span>}
                      {r.ok ? (
                        <span className="rounded bg-[var(--accent)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                          草稿已生成
                        </span>
                      ) : (
                        <span className="rounded bg-[var(--danger)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                          失败
                        </span>
                      )}
                    </div>
                    {r.ok ? (
                      <>
                        <p className="mt-1 text-sm">
                          <span className="text-[var(--dim)]">新标题：</span>
                          {r.newTitle}
                          <span className="text-[var(--dim)]">（{r.newTitle.length}/75 字符）</span>
                        </p>
                        {r.rationale && (
                          <p className="mt-0.5 whitespace-pre-wrap text-xs text-[var(--dim)]">
                            {r.rationale}
                          </p>
                        )}
                      </>
                    ) : (
                      <p className="mt-1 text-sm text-[var(--danger)]">{r.error}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {aiFinished && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onDone}
                  className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-white"
                >
                  完成，返回列表
                </button>
                <span className="text-xs text-[var(--dim)]">
                  列表上这些商品会显示「有待确认草稿」，点开逐个核对后发布；不满意的可以直接删掉草稿，不影响现在的内容。
                </span>
              </div>
            )}
          </div>
        )}
      </section>

      <section aria-label="批量修改设置" className="mb-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
        <h3 className="mb-2 text-sm font-semibold">手工批量修改（统一改一个字段）</h3>
        <div className="grid gap-2 md:grid-cols-2">
          <label className="block text-xs text-[var(--dim)]">
            要改的字段
            <select
              aria-label="要改的字段"
              value={field}
              onChange={(e) => {
                const f = e.target.value as BulkField;
                setField(f);
                if (f === "price" || f === "status") setOperation("set");
                if (f === "status") setValue("active");
                touch();
              }}
              className={inputCls}
            >
              {BULK_FIELDS.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs text-[var(--dim)]">
            改法
            <select
              aria-label="改法"
              value={operation}
              onChange={(e) => {
                setOperation(e.target.value as BulkOperation);
                touch();
              }}
              className={inputCls}
            >
              <option value="replace" disabled={!isTextField}>
                查找替换（把字段里的一段文字统一换掉）
              </option>
              <option value="set">统一设为（整段换成同一个值）</option>
              <option value="prepend" disabled={!isTextField}>
                开头添加
              </option>
              <option value="append" disabled={!isTextField}>
                结尾添加
              </option>
            </select>
          </label>
        </div>

        {operation === "replace" && (
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            <label className="block text-xs text-[var(--dim)]">
              查找（字段里要被换掉的原文）
              <input
                aria-label="查找原文"
                value={find}
                onChange={(e) => {
                  setFind(e.target.value);
                  touch();
                }}
                placeholder="如 (Black)"
                className={inputCls}
              />
            </label>
            <label className="block text-xs text-[var(--dim)]">
              替换为（留空 = 删除这段）
              <input
                aria-label="替换为"
                value={replace}
                onChange={(e) => {
                  setReplace(e.target.value);
                  touch();
                }}
                placeholder="如 , Black"
                className={inputCls}
              />
            </label>
          </div>
        )}
        {operation !== "replace" &&
          (field === "status" ? (
            <label className="mt-2 block text-xs text-[var(--dim)]">
              设为
              <select
                aria-label="设为状态"
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  touch();
                }}
                className={inputCls}
              >
                <option value="active">在售</option>
                <option value="inactive">停售</option>
              </select>
            </label>
          ) : field === "price" ? (
            <label className="mt-2 block text-xs text-[var(--dim)]">
              统一售价 (USD)
              <input
                aria-label="统一售价"
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  touch();
                }}
                inputMode="decimal"
                placeholder="9.99"
                className={inputCls}
              />
            </label>
          ) : (
            <label className="mt-2 block text-xs text-[var(--dim)]">
              {operation === "set" ? "统一设为" : operation === "prepend" ? "添加到开头的内容" : "添加到结尾的内容"}
              <textarea
                aria-label="修改内容"
                rows={2}
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  touch();
                }}
                className={inputCls}
              />
            </label>
          ))}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!canPreview || previewMut.isPending}
            onClick={() => previewMut.mutate()}
            className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {previewMut.isPending ? "生成预览中…" : "生成预览"}
          </button>
          {operation === "replace" && find === "" && (
            <span className="text-xs text-[var(--dim)]">先填「查找」原文才能预览</span>
          )}
          {previewMut.error && (
            <span className="text-sm text-[var(--danger)]">预览失败：{String(previewMut.error)}</span>
          )}
        </div>
      </section>

      {preview && (
        <section aria-label="批量修改预览" className="mb-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="mb-2 text-sm font-medium">
            预览：共 {preview.rows.length} 行，将修改 {preview.changedCount} 行
            {preview.blockedCount > 0 && (
              <span className="text-[var(--danger)]">，{preview.blockedCount} 行被校验拦下</span>
            )}
            {preview.rows.filter((r) => !r.changed && r.issues.length === 0).length > 0 &&
              `，${preview.rows.filter((r) => !r.changed && r.issues.length === 0).length} 行无变化将跳过`}
          </p>
          <ul className="divide-y divide-[var(--border)]">
            {preview.rows.map((r) => (
              <li key={r.id} className="py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-semibold">{r.sku || r.asin}</span>
                  <span className="font-mono text-xs text-[var(--dim)]">{r.asin}</span>
                  {r.issues.length > 0 ? (
                    <span className="rounded bg-[var(--danger)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                      拦截：{r.issues.join("；")}
                    </span>
                  ) : r.changed ? (
                    <span className="rounded bg-[var(--accent)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                      将修改
                    </span>
                  ) : (
                    <span className="rounded bg-[var(--border)] px-1.5 py-0.5 text-[11px] font-medium">
                      无变化，跳过
                    </span>
                  )}
                </div>
                <div className="mt-1 grid gap-2 md:grid-cols-2">
                  <div className="rounded bg-[var(--bg)] px-2 py-1.5">
                    <p className="text-[11px] text-[var(--dim)]">
                      改前{fieldMeta?.max ? ` · ${r.before.length}/${fieldMeta.max} 字符` : ""}
                    </p>
                    <p className="whitespace-pre-wrap break-words text-sm">{r.before || "（空）"}</p>
                  </div>
                  <div
                    className={`rounded px-2 py-1.5 ${
                      r.changed
                        ? "border border-[var(--accent)] bg-[var(--bg)]"
                        : "bg-[var(--bg)]"
                    }`}
                  >
                    <p className="text-[11px] text-[var(--dim)]">
                      改后{fieldMeta?.max ? ` · ${r.after.length}/${fieldMeta.max} 字符` : ""}
                    </p>
                    <p className="whitespace-pre-wrap break-words text-sm">{r.after || "（空）"}</p>
                  </div>
                </div>
              </li>
            ))}
          </ul>

          {!result && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {isTextField && (
                <button
                  type="button"
                  disabled={applyMut.isPending || preview.changedCount === 0}
                  onClick={() => applyMut.mutate("draft")}
                  className="rounded-[var(--radius)] border border-[var(--warn)] px-4 py-1.5 text-sm font-medium text-[var(--warn)] disabled:opacity-50"
                >
                  存为草稿（{preview.changedCount} 行）
                </button>
              )}
              <button
                type="button"
                disabled={applyMut.isPending || preview.changedCount === 0}
                onClick={() => applyMut.mutate("publish")}
                className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
              >
                {applyMut.isPending ? "处理中…" : `直接批量发布（${preview.changedCount} 行）`}
              </button>
              <span className="text-xs text-[var(--dim)]">
                {isTextField
                  ? "存草稿：改动先进每个商品的「待确认草稿」，你逐个确认后才生效。直接发布：立即生效，但每条已自动备份，可在详情页版本历史恢复。"
                  : "售价 / 状态没有草稿环节，直接发布；发布前每条已自动备份，可在详情页版本历史恢复。"}
              </span>
              {applyMut.error && (
                <span className="text-sm text-[var(--danger)]">应用失败：{String(applyMut.error)}</span>
              )}
            </div>
          )}

          {result && (
            <div className="mt-3 rounded-[var(--radius)] border border-[var(--accent)] px-3 py-2">
              <p className="text-sm font-medium">
                {result.mode === "draft" ? "草稿已保存" : "已批量发布"}：成功 {result.applied} 行
                {result.skipped.length > 0 && `，跳过 ${result.skipped.length} 行`}
                {result.failed.length > 0 && (
                  <span className="text-[var(--danger)]">，失败 {result.failed.length} 行</span>
                )}
              </p>
              {result.mode === "draft" && result.applied > 0 && (
                <p className="mt-1 text-sm text-[var(--dim)]">
                  到列表点开对应商品，在「待确认草稿」里核对后点「发布草稿」才会真正生效；列表上会显示「有待确认草稿」。
                </p>
              )}
              {result.mode === "publish" && result.applied > 0 && (
                <p className="mt-1 text-sm text-[var(--dim)]">
                  每条都在版本历史里留了「批量修改前」备份，改错了打开商品详情、到版本历史点「恢复此版本」即可。
                </p>
              )}
              {result.failed.length > 0 && (
                <ul className="mt-1 list-inside list-disc text-sm text-[var(--danger)]">
                  {result.failed.map((f) => (
                    <li key={f.id}>
                      {f.asin}：{f.reasons.join("；")}
                    </li>
                  ))}
                </ul>
              )}
              {result.skipped.length > 0 && (
                <p className="mt-1 text-xs text-[var(--dim)]">
                  跳过：{result.skipped.map((s) => `${s.asin}（${s.reason}）`).join("、")}
                </p>
              )}
              <button
                type="button"
                onClick={onDone}
                className="mt-2 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-white"
              >
                完成，返回列表
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

function ListingDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: ["listing", id],
    queryFn: () => api.getListing({ id }),
  });
  const [fields, setFields] = useState<Fields | null>(null);
  const [savedNote, setSavedNote] = useState("");
  const [serverIssues, setServerIssues] = useState<string[] | null>(null);
  const [refreshResult, setRefreshResult] = useState<RefreshResult | null>(null);
  const [confirmRefresh, setConfirmRefresh] = useState(false);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["listing", id] });
    queryClient.invalidateQueries({ queryKey: ["listings"] });
  };

  const saveMut = useMutation({
    mutationFn: async (f: Fields) =>
      api.saveFields({
        id,
        fields: { ...f, bullets: f.bullets.map((b) => b.trim()).filter(Boolean) },
      }),
    onSuccess: (res) => {
      setServerIssues(res.issues);
      setSavedNote(res.issues.length ? "已保存，仍有问题待处理" : "已保存，校验通过");
      invalidate();
    },
    ...inlineError,
  });
  const aiMut = useMutation({
    mutationFn: async () => api.aiOptimize({ id }),
    onSuccess: invalidate,
    ...inlineError,
  });
  const confirmMut = useMutation({
    mutationFn: async () => api.confirmReady({ id }),
    onSuccess: invalidate,
  });
  const refreshMut = useMutation({
    mutationFn: async () => api.refreshListing({ id }),
    onSuccess: (res) => {
      setRefreshResult(res);
      setConfirmRefresh(false);
      if (res.ok) {
        // The form now re-reads the refreshed saved content.
        setFields(null);
        setServerIssues(null);
        setSavedNote("");
        invalidate();
      }
    },
    onError: (e) =>
      setRefreshResult({
        ok: false,
        error: String(e),
        asin: "",
        changedFields: [],
        changes: [],
        imageCountBefore: 0,
        imageCountAfter: 0,
        refreshedAt: new Date().toISOString(),
      }),
  });

  if (detail.isPending)
    return <p className="py-10 text-center text-sm text-[var(--dim)]">加载中…</p>;
  if (detail.error || !detail.data)
    return (
      <div className="py-10 text-center">
        <p className="text-sm text-[var(--danger)]">加载失败：{String(detail.error)}</p>
        <button type="button" onClick={onBack} className="mt-3 text-sm text-[var(--accent)]">
          返回列表
        </button>
      </div>
    );

  const d = detail.data;
  const current: Fields = fields ?? d.fields;
  const liveIssues = validateFields(current, d.listing.model, d.images);
  const shownIssues = serverIssues ?? liveIssues;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
        >
          ← 返回
        </button>
        <span className="font-mono text-base font-semibold">{d.listing.sku || d.listing.asin}</span>
        <span className="font-mono text-sm text-[var(--dim)]">{d.listing.asin}</span>
        <span className={`rounded px-2 py-0.5 text-xs font-medium ${syncChipClass(d.listing.syncStatus)}`}>
          {SYNC_LABEL[d.listing.syncStatus]}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          disabled={refreshMut.isPending}
          onClick={() => {
            const dirty =
              fields != null && JSON.stringify(fields) !== JSON.stringify(d.fields);
            if (dirty && !confirmRefresh) {
              setConfirmRefresh(true);
              return;
            }
            refreshMut.mutate();
          }}
          className="rounded-[var(--radius)] border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)] disabled:opacity-50"
        >
          {refreshMut.isPending ? "从亚马逊刷新中…" : "从亚马逊刷新"}
        </button>
        <button
          type="button"
          disabled={aiMut.isPending}
          onClick={() => aiMut.mutate()}
          className="rounded-[var(--radius)] bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {aiMut.isPending ? "AI 优化中…" : "AI 优化（生成草稿）"}
        </button>
        <button
          type="button"
          disabled={confirmMut.isPending || d.listing.syncStatus === "ready"}
          onClick={() => confirmMut.mutate()}
          className="rounded-[var(--radius)] border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)] disabled:opacity-50"
        >
          确认无误 · 标记待提交
        </button>
      </div>
      {aiMut.error && (
        <p className="mb-3 rounded-[var(--radius)] border border-[var(--danger)] px-3 py-2 text-sm text-[var(--danger)]">
          AI 优化失败：{String(aiMut.error)}
        </p>
      )}
      {confirmRefresh && !refreshMut.isPending && (
        <div className="mb-3 rounded-[var(--radius)] border border-[var(--warn)] bg-[var(--surface)] px-3 py-2">
          <p className="text-sm">
            你在文字框里有还没保存的修改。刷新会用亚马逊现在的数据覆盖 ERP
            已保存的内容（覆盖前自动备份到版本历史），没保存的修改会丢掉。继续？
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => refreshMut.mutate()}
              className="rounded-[var(--radius)] bg-[var(--warn)] px-3 py-1.5 text-sm font-medium text-white"
            >
              继续刷新
            </button>
            <button
              type="button"
              onClick={() => setConfirmRefresh(false)}
              className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-1.5 text-sm"
            >
              先不刷，我先保存
            </button>
          </div>
        </div>
      )}
      {refreshResult && (
        <div
          className={`mb-3 rounded-[var(--radius)] border bg-[var(--surface)] px-3 py-2 ${
            refreshResult.ok ? "border-[var(--accent)]" : "border-[var(--danger)]"
          }`}
        >
          {refreshResult.ok ? (
            <>
              <p className="text-sm font-medium text-[var(--accent)]">
                {refreshResult.changedFields.length > 0
                  ? `已从亚马逊刷新 · ${fmtTime(refreshResult.refreshedAt)} · 更新了：${refreshResult.changedFields.join("、")}（刷新前的内容已备份到版本历史）`
                  : `已从亚马逊刷新 · ${fmtTime(refreshResult.refreshedAt)} · 亚马逊数据与 ERP 一致，没有变化`}
              </p>
              {refreshResult.changes.length > 0 && (
                <ul className="mt-2 space-y-2">
                  {refreshResult.changes.map((c) => (
                    <li key={c.field} className="text-sm">
                      <span className="font-medium">{c.label}</span>
                      <span className="mt-0.5 grid gap-1 md:grid-cols-2">
                        <span className="block whitespace-pre-wrap break-words rounded bg-[var(--bg)] px-2 py-1 text-xs">
                          刷新前：{c.before || "（空）"}
                        </span>
                        <span className="block whitespace-pre-wrap break-words rounded bg-[var(--bg)] px-2 py-1 text-xs">
                          亚马逊现在：{c.after || "（空）"}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-1 text-xs text-[var(--dim)]">
                说明：亮点（Product Highlights）亚马逊目录接口不返回，刷新不会动它；某个字段亚马逊没返回内容时也不会清空 ERP 里已有的。
              </p>
            </>
          ) : (
            <p className="text-sm text-[var(--danger)]">
              从亚马逊刷新失败：{refreshResult.error}
            </p>
          )}
        </div>
      )}

      <MetaEditor key={d.listing.updatedAt} detail={d} onSaved={invalidate} />

      {shownIssues.length > 0 && (
        <div className="mb-3 rounded-[var(--radius)] border border-[var(--danger)] bg-[var(--surface)] px-3 py-2">
          <p className="text-sm font-medium text-[var(--danger)]">校验问题（{shownIssues.length}）</p>
          <ul className="mt-1 list-inside list-disc text-sm">
            {shownIssues.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      )}

      <section aria-label="文字内容" className="mb-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
        <h2 className="mb-2 text-sm font-semibold">文字内容（当前已保存）</h2>
        <FieldsForm
          value={current}
          onChange={(f) => {
            setFields(f);
            setServerIssues(null);
            setSavedNote("");
          }}
        />
        <div className="mt-2 flex items-center gap-3">
          <button
            type="button"
            disabled={saveMut.isPending}
            onClick={() => saveMut.mutate(current)}
            className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          >
            保存文字
          </button>
          {savedNote && <span className="text-sm text-[var(--dim)]">{savedNote}</span>}
          {saveMut.error && (
            <span className="text-sm text-[var(--danger)]">保存失败：{String(saveMut.error)}</span>
          )}
        </div>
      </section>

      {d.draft && (
        <DraftPanel detail={d} onChanged={invalidate} onPublished={() => setFields(null)} />
      )}

      <SubmissionPanel detail={d} onChanged={invalidate} />

      <ImagesPanel detail={d} />

      <VersionsPanel detail={d} onChanged={invalidate} onRestored={() => setFields(null)} />

      <DangerZone id={id} asin={d.listing.asin} onDeleted={onBack} />
    </div>
  );
}

function MetaEditor({ detail, onSaved }: { detail: Detail; onSaved: () => void }) {
  const l = detail.listing;
  const [sku, setSku] = useState(l.sku);
  const [model, setModel] = useState(l.model);
  const [color, setColor] = useState(l.color);
  const [price, setPrice] = useState(l.price != null ? String(l.price) : "");
  const [status, setStatus] = useState(l.status);
  const mut = useMutation({
    mutationFn: async () =>
      api.updateListingMeta({
        id: l.id,
        sku,
        model,
        color,
        status: status === "inactive" ? "inactive" : "active",
        price: price.trim() === "" ? null : Number(price),
      }),
    onSuccess: onSaved,
    ...inlineError,
  });
  const inputCls =
    "w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-sm";
  return (
    <section aria-label="基本信息" className="mb-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <h2 className="mb-2 text-sm font-semibold">基本信息</h2>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
        <label className="text-xs text-[var(--dim)]">
          卖家 SKU
          <input aria-label="卖家 SKU" value={sku} onChange={(e) => setSku(e.target.value)} className={inputCls} />
        </label>
        <label className="text-xs text-[var(--dim)]">
          款号
          <input aria-label="款号" value={model} onChange={(e) => setModel(e.target.value)} className={inputCls} />
        </label>
        <label className="text-xs text-[var(--dim)]">
          颜色
          <input aria-label="颜色" value={color} onChange={(e) => setColor(e.target.value)} className={inputCls} />
        </label>
        <label className="text-xs text-[var(--dim)]">
          售价 (USD)
          <input aria-label="售价" {...FIELDS.updateListingMeta.price} value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" className={inputCls} />
        </label>
        <label className="text-xs text-[var(--dim)]">
          状态
          <select aria-label="在售状态" value={status} onChange={(e) => setStatus(e.target.value)} className={inputCls}>
            <option value="active">在售</option>
            <option value="inactive">停售</option>
          </select>
        </label>
      </div>
      <button
        type="button"
        disabled={mut.isPending}
        onClick={() => mut.mutate()}
        className="mt-2 rounded-[var(--radius)] border border-[var(--border)] px-3 py-1.5 text-sm disabled:opacity-50"
      >
        保存基本信息
      </button>
      {mut.error && <span className="ml-2 text-sm text-[var(--danger)]">{String(mut.error)}</span>}
    </section>
  );
}

function CharCount({ n, max }: { n: number; max: number }) {
  return (
    <span className={`font-mono text-xs ${n > max ? "font-semibold text-[var(--danger)]" : "text-[var(--dim)]"}`}>
      {n}/{max}
    </span>
  );
}

function FieldsForm({ value, onChange }: { value: Fields; onChange: (f: Fields) => void }) {
  const ta =
    "mt-0.5 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-sm";
  const bulletsText = value.bullets.join("\n");
  return (
    <div className="space-y-3">
      <label className="block text-xs text-[var(--dim)]">
        <span className="flex items-center justify-between">
          <span>标题（保留款号）</span>
          <CharCount n={value.title.length} max={75} />
        </span>
        <textarea
          aria-label="标题"
          rows={2}
          value={value.title}
          onChange={(e) => onChange({ ...value, title: e.target.value })}
          className={ta}
        />
      </label>
      <label className="block text-xs text-[var(--dim)]">
        <span className="flex items-center justify-between">
          <span>商品亮点 Highlights（逗号分隔短语，不重复标题核心词）</span>
          <CharCount n={value.highlights.length} max={125} />
        </span>
        <textarea
          aria-label="商品亮点"
          rows={2}
          value={value.highlights}
          onChange={(e) => onChange({ ...value, highlights: e.target.value })}
          className={ta}
        />
      </label>
      <label className="block text-xs text-[var(--dim)]">
        长描述
        <textarea
          aria-label="长描述"
          rows={4}
          value={value.description}
          onChange={(e) => onChange({ ...value, description: e.target.value })}
          className={ta}
        />
      </label>
      <label className="block text-xs text-[var(--dim)]">
        五点 Bullets（一行一条）
        <textarea
          aria-label="五点描述"
          rows={5}
          value={bulletsText}
          onChange={(e) => onChange({ ...value, bullets: e.target.value.split("\n") })}
          className={ta}
        />
      </label>
      <label className="block text-xs text-[var(--dim)]">
        搜索词 Search Terms
        <textarea
          aria-label="搜索词"
          rows={2}
          value={value.searchTerms}
          onChange={(e) => onChange({ ...value, searchTerms: e.target.value })}
          className={ta}
        />
      </label>
    </div>
  );
}

function DraftPanel({
  detail,
  onChanged,
  onPublished,
}: {
  detail: Detail;
  onChanged: () => void;
  onPublished: () => void;
}) {
  const draft = detail.draft;
  const [fields, setFields] = useState<Fields | null>(null);
  const [note, setNote] = useState("");
  const id = detail.listing.id;
  const queryClient = useQueryClient();
  const refresh = () => {
    onChanged();
    queryClient.invalidateQueries({ queryKey: ["listing", id] });
  };
  const saveMut = useMutation({
    mutationFn: async (f: Fields) =>
      api.saveDraft({
        id,
        fields: { ...f, bullets: f.bullets.map((b) => b.trim()).filter(Boolean) },
      }),
    onSuccess: () => {
      setNote("草稿修改已保存");
      refresh();
    },
    ...inlineError,
  });
  const publishMut = useMutation({
    mutationFn: async () => api.publishDraft({ id }),
    onSuccess: (res) => {
      setFields(null);
      onPublished();
      refresh();
      setNote(res.issues.length ? "草稿已发布，仍有校验问题" : "草稿已发布，校验通过");
    },
    ...inlineError,
  });
  const discardMut = useMutation({
    mutationFn: async () => api.discardDraft({ id }),
    onSuccess: refresh,
  });
  if (!draft) return null;
  const current: Fields = fields ?? draft.fields;
  const draftIssues = validateFields(current, detail.listing.model, detail.images);
  return (
    <section aria-label="待确认草稿" className="mb-3 rounded-[var(--radius)] border-2 border-[var(--warn)] bg-[var(--surface)] p-3">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">
          待确认草稿（{draft.source === "ai" ? "AI 生成" : "手动"}）· {fmtTime(draft.createdAt)}
        </h2>
        {draftIssues.length > 0 && (
          <span className="rounded bg-[var(--danger)] px-1.5 py-0.5 text-[11px] font-medium text-white">
            草稿有 {draftIssues.length} 个校验问题
          </span>
        )}
      </div>
      <p className="mb-2 text-xs text-[var(--dim)]">
        草稿不会自动生效：你可以先改，确认后点「发布草稿」才会替换当前内容，发布前会自动备份旧版本。
      </p>
      {draft.rationale && (
        <pre className="mb-2 whitespace-pre-wrap rounded bg-[var(--bg)] px-2 py-1.5 font-sans text-xs">
          {draft.rationale}
        </pre>
      )}
      {draft.imageNotes.length > 0 && (
        <ul className="mb-2 list-inside list-disc text-xs">
          {draft.imageNotes.map((n) => (
            <li key={n.slot}>
              <span className="font-mono">{n.slot}</span>：{n.note}
            </li>
          ))}
        </ul>
      )}
      <FieldsForm value={current} onChange={setFields} />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={saveMut.isPending || fields == null}
          onClick={() => fields && saveMut.mutate(fields)}
          className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-1.5 text-sm disabled:opacity-50"
        >
          保存草稿修改
        </button>
        {fields == null && (
          <span className="text-xs text-[var(--dim)]">先在上面改动草稿内容，这里才能保存</span>
        )}
        <button
          type="button"
          disabled={publishMut.isPending}
          onClick={() => publishMut.mutate()}
          className="rounded-[var(--radius)] bg-[var(--warn)] px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          发布草稿
        </button>
        <button
          type="button"
          disabled={discardMut.isPending}
          onClick={() => discardMut.mutate()}
          className="rounded-[var(--radius)] px-3 py-1.5 text-sm text-[var(--danger)] disabled:opacity-50"
        >
          放弃草稿
        </button>
        {note && <span className="text-sm text-[var(--dim)]">{note}</span>}
        {(saveMut.error || publishMut.error) && (
          <span className="text-sm text-[var(--danger)]">
            {String(saveMut.error ?? publishMut.error)}
          </span>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Submission to Amazon (single listing)
// ---------------------------------------------------------------------------

function SubmissionPanel({
  detail,
  onChanged,
}: {
  detail: Detail;
  onChanged: () => void;
}) {
  const id = detail.listing.id;
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api.getSettings({}) });
  const pt = settings.data?.productType ?? null;
  const [preview, setPreview] = useState<PreviewItem | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitRes, setSubmitRes] = useState<SubmitRes | null>(null);
  const [statusRes, setStatusRes] = useState<StatusRes | null>(null);
  const [busy, setBusy] = useState<"preview" | "submit" | "status" | null>(null);

  const l = detail.listing;
  const shownStatus = statusRes?.status ?? l.submissionStatus;
  const shownIssues = statusRes?.issues ?? l.submissionIssues;

  const doPreview = async () => {
    setBusy("preview");
    setPreviewError("");
    try {
      const res = await api.previewSubmit({ id });
      setPreview(res.items[0] ?? null);
      if (res.productTypeError) setPreviewError(res.productTypeError);
    } catch (e) {
      setPreviewError(String(e));
    }
    setBusy(null);
  };
  const doSubmit = async () => {
    setBusy("submit");
    try {
      const res = await api.submitListing({ id });
      setSubmitRes(res);
      setStatusRes(null);
      setConfirmSubmit(false);
      onChanged();
    } catch (e) {
      setSubmitRes({
        ok: false,
        error: String(e),
        id,
        asin: l.asin,
        sku: l.sku,
        submissionId: null,
        status: null,
        issues: [],
        warnings: [],
        submittedAt: null,
      });
    }
    setBusy(null);
  };
  const doStatus = async () => {
    setBusy("status");
    try {
      const res = await api.checkSubmissionStatus({ ids: [id] });
      setStatusRes(res.results[0] ?? null);
      onChanged();
    } catch {
      setStatusRes({
        id,
        asin: l.asin,
        sku: l.sku,
        submissionId: l.submissionId,
        status: l.submissionStatus,
        issues: l.submissionIssues,
        error: "状态查询请求被中断，请重试",
        note: null,
      });
    }
    setBusy(null);
  };

  return (
    <section aria-label="提交到亚马逊" className="mb-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">提交到亚马逊（Listings 接口）</h2>
        {pt && (
          <span className="rounded bg-[var(--border)] px-1.5 py-0.5 text-[11px] font-medium">
            产品类型 {pt.name}
          </span>
        )}
        {shownStatus && (
          <span
            className={`rounded px-1.5 py-0.5 text-[11px] font-medium text-white ${
              shownStatus === "ACCEPTED" ? "bg-[var(--accent)]" : "bg-[var(--warn)]"
            }`}
          >
            {shownStatus}
          </span>
        )}
      </div>
      <p className="text-xs text-[var(--dim)]">
        把当前已保存的标题、五点、长描述、搜索词按产品类型格式真正推送到亚马逊：走 PATCH 部分更新，只替换亚马逊上这四个属性，其他属性（品牌、产地、价格等）保持原样不动。先预览将要发出的 PATCH 请求体（预览不调用亚马逊），确认无误再提交；提交结果（submissionId、状态、亚马逊返回的问题）会记在这个商品上。只有已标记「待提交」的商品能提交。
      </p>
      {!pt && (
        <p className="mt-2 text-sm text-[var(--warn)]">
          产品类型还没查询：先到「亚马逊连接」里点「查询包的产品类型」。
        </p>
      )}
      {l.submissionId && (
        <p className="mt-2 text-sm">
          上次提交：<span className="font-mono text-xs">{l.submissionId}</span>
          {l.submittedAt && (
            <span className="text-[var(--dim)]"> · {fmtTime(l.submittedAt)}</span>
          )}
          {shownStatus && <span> · 状态 {shownStatus}</span>}
        </p>
      )}
      {shownIssues.length > 0 && (
        <ul className="mt-1 list-inside list-disc text-sm text-[var(--danger)]">
          {shownIssues.map((iss, i) => (
            <li key={`${iss.code}-${i}`}>
              {iss.code ? `${iss.code}：` : ""}
              {iss.message}
              {iss.attributeNames.length > 0 && `（属性：${iss.attributeNames.join("、")}）`}
            </li>
          ))}
        </ul>
      )}
      {statusRes?.error && (
        <p className="mt-1 text-sm text-[var(--danger)]">状态查询：{statusRes.error}</p>
      )}
      {statusRes?.note && (
        <p className="mt-1 text-sm text-[var(--dim)]">状态查询说明：{statusRes.note}</p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy != null || !pt}
          onClick={() => void doPreview()}
          className="rounded-[var(--radius)] border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)] disabled:opacity-50"
        >
          {busy === "preview" ? "生成预览中…" : "预览将要提交的内容"}
        </button>
        {l.submissionId && (
          <button
            type="button"
            disabled={busy != null}
            onClick={() => void doStatus()}
            className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-1.5 text-sm disabled:opacity-50"
          >
            {busy === "status" ? "查询中…" : "查询提交状态"}
          </button>
        )}
        {!confirmSubmit ? (
          <button
            type="button"
            disabled={busy != null || !pt || l.syncStatus !== "ready"}
            onClick={() => setConfirmSubmit(true)}
            className="rounded-[var(--radius)] bg-[var(--danger)] px-4 py-1.5 text-sm font-bold text-white disabled:opacity-50"
          >
            提交这个商品到亚马逊
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={busy != null}
              onClick={() => void doSubmit()}
              className="rounded-[var(--radius)] bg-[var(--danger)] px-4 py-1.5 text-sm font-bold text-white disabled:opacity-50"
            >
              {busy === "submit" ? "提交中…" : "确认提交（会真发到亚马逊）"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmSubmit(false)}
              className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-1.5 text-sm"
            >
              先不提交
            </button>
          </>
        )}
        {l.syncStatus !== "ready" && (
          <span className="text-xs text-[var(--dim)]">
            当前状态是「{SYNC_LABEL[l.syncStatus] ?? l.syncStatus}」，先点上方「确认无误 · 标记待提交」才能提交。
          </span>
        )}
      </div>
      {previewError && (
        <p className="mt-2 text-sm text-[var(--danger)]">{previewError}</p>
      )}
      {preview && (
        <div className="mt-2">
          {preview.warnings.length > 0 && (
            <ul className="list-inside list-disc text-sm text-[var(--warn)]">
              {preview.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          {preview.body && (
            <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded bg-[var(--bg)] p-2 font-mono text-[11px]">
              {JSON.stringify(preview.body, null, 2)}
            </pre>
          )}
        </div>
      )}
      {submitRes && (
        <div
          className={`mt-2 rounded-[var(--radius)] border px-3 py-2 ${
            submitRes.ok ? "border-[var(--accent)]" : "border-[var(--danger)]"
          }`}
        >
          {submitRes.ok ? (
            <p className="text-sm font-medium">
              已提交：状态 {submitRes.status ?? "（亚马逊未返回状态）"}
              {submitRes.submissionId && (
                <span className="font-mono text-xs"> · {submitRes.submissionId}</span>
              )}
              。稍后可点「查询提交状态」看最终结果（ACCEPTED / INVALID）。
            </p>
          ) : (
            <p className="text-sm text-[var(--danger)]">提交失败：{submitRes.error}</p>
          )}
          {submitRes.warnings.length > 0 && (
            <ul className="mt-1 list-inside list-disc text-xs text-[var(--warn)]">
              {submitRes.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          {submitRes.issues.length > 0 && (
            <ul className="mt-1 list-inside list-disc text-sm text-[var(--danger)]">
              {submitRes.issues.map((iss, i) => (
                <li key={`${iss.code}-${i}`}>
                  {iss.code ? `${iss.code}：` : ""}
                  {iss.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

function ImagesPanel({ detail }: { detail: Detail }) {
  const bySlot = new Map(detail.images.map((i) => [i.slot, i]));
  return (
    <section aria-label="图片" className="mb-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <h2 className="mb-1 text-sm font-semibold">图片（MAIN 主图 + PT01–PT08）</h2>
      <p className="mb-2 text-xs text-[var(--dim)]">
        图片仅供查看。目标：PNG、白底、1:1、2000×2000 以上。
      </p>
      <div className="grid grid-cols-3 gap-2 md:grid-cols-5">
        {SLOTS.map((slot) => (
          <ImageCell key={slot} slot={slot} image={bySlot.get(slot)} />
        ))}
      </div>
    </section>
  );
}

function ImageCell({ slot, image }: { slot: string; image?: ImageSlot }) {
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] p-2">
      <div className="mb-1 flex items-center justify-between">
        <span className="font-mono text-xs font-semibold">{slot}</span>
        {image && (
          <span className="text-[10px] text-[var(--dim)]">
            {image.kind === "upload" ? "上传" : "链接"}
            {image.width && image.height ? ` · ${image.width}×${image.height}` : ""}
          </span>
        )}
      </div>
      <div className="flex aspect-square items-center justify-center overflow-hidden rounded border border-[var(--border)] bg-white">
        {image?.displayUrl ? (
          <img src={image.displayUrl} alt={`${slot} 图片`} className="h-full w-full object-contain" />
        ) : (
          <span className="text-xs text-[var(--dim)]">无图</span>
        )}
      </div>
      {image?.aiNote && <p className="mt-1 text-[11px] text-[var(--dim)]">AI 检查：{image.aiNote}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Versions + danger zone
// ---------------------------------------------------------------------------

function VersionsPanel({
  detail,
  onChanged,
  onRestored,
}: {
  detail: Detail;
  onChanged: () => void;
  onRestored: () => void;
}) {
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const mut = useMutation({
    mutationFn: async (versionId: number) =>
      api.restoreVersion({ id: detail.listing.id, versionId }),
    onSuccess: () => {
      setConfirmId(null);
      onRestored();
      onChanged();
    },
    ...inlineError,
  });
  if (detail.versions.length === 0) return null;
  return (
    <section aria-label="版本历史" className="mb-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <h2 className="mb-2 text-sm font-semibold">版本历史（发布 / 恢复前自动备份）</h2>
      <ul className="divide-y divide-[var(--border)]">
        {detail.versions.map((v) => (
          <li key={v.id} className="flex items-center gap-2 py-1.5 text-sm">
            <span className="flex-1">
              {v.note} <span className="text-xs text-[var(--dim)]">{fmtTime(v.createdAt)}</span>
            </span>
            {confirmId === v.id ? (
              <>
                <button
                  type="button"
                  disabled={mut.isPending}
                  onClick={() => mut.mutate(v.id)}
                  className="rounded bg-[var(--danger)] px-2 py-1 text-xs font-medium text-white"
                >
                  确认恢复
                </button>
                <button type="button" onClick={() => setConfirmId(null)} className="rounded px-2 py-1 text-xs">
                  取消
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmId(v.id)}
                className="rounded border border-[var(--border)] px-2 py-1 text-xs"
              >
                恢复此版本
              </button>
            )}
          </li>
        ))}
      </ul>
      {mut.error && <p className="mt-1 text-sm text-[var(--danger)]">{String(mut.error)}</p>}
    </section>
  );
}

function DangerZone({ id, asin, onDeleted }: { id: number; asin: string; onDeleted: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState("");
  const mut = useMutation({
    mutationFn: async () => api.deleteListing({ id }),
    onSuccess: onDeleted,
    ...inlineError,
  });
  const canDelete = typed.trim().toUpperCase() === asin.toUpperCase();
  return (
    <section
      aria-label="危险操作：删除商品"
      className="rounded-[var(--radius)] border-2 border-[var(--danger)] bg-[color-mix(in_srgb,var(--danger)_8%,var(--surface))] p-3"
    >
      <div className="flex items-start gap-2">
        <span
          aria-hidden="true"
          className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--danger)] text-sm font-bold text-white"
        >
          !
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold text-[var(--danger)]">危险操作：删除整个商品</h2>
          <p className="mt-0.5 text-sm font-medium">
            这是删商品，不是删图片。删除后，ASIN {asin}{" "}
            的标题、亮点、描述、图片记录、草稿和版本历史会全部从 ERP 里永久清除，无法恢复。
          </p>
          {confirm ? (
            <div className="mt-2">
              <label className="block text-xs font-medium text-[var(--danger)]">
                如需继续，请手动输入这个 ASIN（{asin}）再点删除
                <input
                  aria-label="输入 ASIN 确认删除"
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  placeholder={asin}
                  autoComplete="off"
                  className="mt-1 w-full max-w-xs rounded-[var(--radius)] border-2 border-[var(--danger)] bg-[var(--surface)] px-2 py-1.5 font-mono text-sm"
                />
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={mut.isPending || !canDelete}
                  onClick={() => mut.mutate()}
                  className="rounded bg-[var(--danger)] px-4 py-1.5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {mut.isPending ? "删除中…" : "永久删除这个商品"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirm(false);
                    setTyped("");
                  }}
                  className="rounded border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
                >
                  取消，我点错了
                </button>
                {!canDelete && (
                  <span className="text-xs text-[var(--danger)]">输入 ASIN 完全一致后才能删除</span>
                )}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirm(true)}
              className="mt-2 rounded border-2 border-[var(--danger)] bg-[var(--surface)] px-3 py-1.5 text-sm font-bold text-[var(--danger)]"
            >
              删除这个商品…
            </button>
          )}
        </div>
      </div>
      {mut.error && <p className="mt-1 text-sm text-[var(--danger)]">{String(mut.error)}</p>}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------

function ModalShell({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" role="dialog" aria-label={title}>
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius)] bg-[var(--surface)] p-4 pb-safe sm:rounded-[var(--radius)]">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="关闭" className="rounded px-2 py-1 text-lg leading-none">
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function AddModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const [asin, setAsin] = useState("");
  const [sku, setSku] = useState("");
  const [model, setModel] = useState("");
  const [color, setColor] = useState("");
  const [title, setTitle] = useState("");
  const mut = useMutation({
    mutationFn: async () => api.createListing({ asin, sku, model, color, title }),
    onSuccess: (res) => onCreated(res.id),
    ...inlineError,
  });
  const inputCls =
    "mt-0.5 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-sm";
  return (
    <ModalShell title="新增 ASIN" onClose={onClose}>
      <div className="space-y-2">
        <label className="block text-xs text-[var(--dim)]">
          ASIN（必填）
          <input aria-label="ASIN" {...FIELDS.createListing.asin} value={asin} onChange={(e) => setAsin(e.target.value)} placeholder="B0…" className={`${inputCls} font-mono`} />
        </label>
        <label className="block text-xs text-[var(--dim)]">
          卖家 SKU
          <input aria-label="卖家 SKU" value={sku} onChange={(e) => setSku(e.target.value)} placeholder="如 1000-Black" className={inputCls} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-xs text-[var(--dim)]">
            款号
            <input aria-label="款号" value={model} onChange={(e) => setModel(e.target.value)} className={inputCls} />
          </label>
          <label className="block text-xs text-[var(--dim)]">
            颜色
            <input aria-label="颜色" value={color} onChange={(e) => setColor(e.target.value)} className={inputCls} />
          </label>
        </div>
        <label className="block text-xs text-[var(--dim)]">
          标题（可稍后补）
          <input aria-label="标题" value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} />
        </label>
        <p className="text-xs text-[var(--dim)]">
          添加后在详情页补齐亮点、描述、五点和搜索词；图片通过导入带入，在详情页查看。已有相同 ASIN 时会直接打开它，不会重复创建。
        </p>
        <button
          type="button"
          disabled={asin.trim().length < 6 || mut.isPending}
          onClick={() => mut.mutate()}
          className="w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          添加并打开
        </button>
        {mut.error && <p className="text-sm text-[var(--danger)]">{String(mut.error)}</p>}
      </div>
    </ModalShell>
  );
}

interface ImportItem {
  asin: string;
  sku?: string;
  model?: string;
  color?: string;
  title?: string;
  highlights?: string;
  description?: string;
  bullets?: string[];
  searchTerms?: string;
  price?: number | null;
  images?: { slot: string; url: string }[];
}

function parseImport(text: string): ImportItem[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const parsed: unknown = JSON.parse(trimmed);
    const arr = Array.isArray(parsed)
      ? parsed
      : (parsed as { items?: unknown[] }).items;
    if (!Array.isArray(arr)) throw new Error("JSON 顶层应是数组，或带 items 数组的对象");
    return arr.map((raw) => {
      const o = raw as Record<string, unknown>;
      const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
      const images: { slot: string; url: string }[] = [];
      const rawImages = o.images;
      if (Array.isArray(rawImages)) {
        for (const im of rawImages) {
          const io = im as { slot?: unknown; url?: unknown };
          if (typeof io.slot === "string" && typeof io.url === "string")
            images.push({ slot: io.slot.toUpperCase(), url: io.url });
        }
      }
      return {
        asin: str("asin"),
        sku: str("sku"),
        model: str("model"),
        color: str("color"),
        title: str("title"),
        highlights: str("highlights"),
        description: str("description"),
        bullets: Array.isArray(o.bullets)
          ? (o.bullets as unknown[]).filter((b): b is string => typeof b === "string")
          : [],
        searchTerms: str("searchTerms") || str("search_terms"),
        price: typeof o.price === "number" ? o.price : null,
        images,
      };
    });
  }
  // CSV / TSV with a header row.
  const delim = trimmed.includes("\t") ? "\t" : ",";
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) throw new Error("CSV 至少需要表头 + 一行数据");
  const splitRow = (line: string): string[] => {
    if (delim === "\t") return line.split("\t").map((s) => s.trim());
    const out: string[] = [];
    let cur = "";
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (inQ) {
        if (c === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (c === '"') inQ = false;
        else cur += c ?? "";
      } else if (c === '"') inQ = true;
      else if (c === ",") {
        out.push(cur.trim());
        cur = "";
      } else cur += c ?? "";
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitRow(lines[0] ?? "").map((h) => h.toLowerCase());
  const idx = (names: string[]) => headers.findIndex((h) => names.includes(h));
  const col = {
    asin: idx(["asin"]),
    sku: idx(["sku", "seller_sku", "卖家sku"]),
    model: idx(["model", "款号"]),
    color: idx(["color", "colour", "颜色"]),
    title: idx(["title", "标题"]),
    highlights: idx(["highlights", "亮点"]),
    description: idx(["description", "描述"]),
    bullets: idx(["bullets", "五点"]),
    searchTerms: idx(["searchterms", "search_terms", "搜索词"]),
    price: idx(["price", "售价"]),
    image: idx(["image", "images", "图片", "main_image"]),
  };
  if (col.asin < 0) throw new Error("CSV 表头里没找到 asin 列");
  return lines.slice(1).map((line) => {
    const cells = splitRow(line);
    const get = (i: number) => (i >= 0 ? (cells[i] ?? "") : "");
    const imgCell = get(col.image);
    const urls = imgCell
      ? imgCell.split("|").map((s) => s.trim()).filter((s) => s.startsWith("http"))
      : [];
    return {
      asin: get(col.asin),
      sku: get(col.sku),
      model: get(col.model),
      color: get(col.color),
      title: get(col.title),
      highlights: get(col.highlights),
      description: get(col.description),
      bullets: get(col.bullets)
        ? get(col.bullets).split("|").map((s) => s.trim()).filter(Boolean)
        : [],
      searchTerms: get(col.searchTerms),
      price: get(col.price) ? Number(get(col.price)) || null : null,
      images: urls.map((url, i) => ({ slot: SLOTS[i] ?? "PT08", url })),
    };
  });
}

function ImportModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<string>("");
  const mut = useMutation({
    mutationFn: async (items: ImportItem[]) =>
      api.importListings({
        items: items.map((it) => ({
          asin: it.asin,
          sku: it.sku ?? "",
          model: it.model ?? "",
          color: it.color ?? "",
          title: it.title ?? "",
          highlights: it.highlights ?? "",
          description: it.description ?? "",
          bullets: it.bullets ?? [],
          searchTerms: it.searchTerms ?? "",
          price: it.price ?? null,
          images: it.images ?? [],
        })),
      }),
    onSuccess: (res) => {
      setResult(
        `导入完成：新增 ${res.created}，更新 ${res.updated}${res.errors.length ? `；失败 ${res.errors.length}：${res.errors.slice(0, 3).join("；")}` : ""}`,
      );
      if (res.created + res.updated > 0) setTimeout(onDone, 900);
    },
    onError: (e) => setResult(`导入失败：${String(e)}`),
  });
  return (
    <ModalShell title="批量导入" onClose={onClose}>
      <p className="mb-2 text-xs text-[var(--dim)]">
        支持两种格式：① ERP 导出的 JSON（可原样导回）；② CSV/TSV，表头需含 asin，可带
        sku、model、color、title、highlights、description、bullets（用 | 分隔）、searchTerms、price、image（多个图片链接用
        | 分隔，按 MAIN、PT01… 顺序）。按 ASIN 更新已有商品，不会覆盖已上传的图片。
      </p>
      <label className="block text-xs text-[var(--dim)]">
        粘贴导入内容
        <textarea
          aria-label="导入内容"
          rows={9}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="mt-0.5 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 font-mono text-xs"
          placeholder='[{"asin":"B0…","sku":"1000-Black","model":"1000","color":"Black","title":"…","images":[{"slot":"MAIN","url":"https://…"}]}]'
        />
      </label>
      <button
        type="button"
        disabled={!text.trim() || mut.isPending}
        onClick={() => {
          try {
            const items = parseImport(text).filter((i) => i.asin.trim().length >= 6);
            if (items.length === 0) {
              setResult("没有解析到有效 ASIN 行");
              return;
            }
            mut.mutate(items);
          } catch (e) {
            setResult(`解析失败：${e instanceof Error ? e.message : String(e)}`);
          }
        }}
        className="mt-2 w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        {mut.isPending ? "导入中…" : "开始导入"}
      </button>
      {result && <p className="mt-2 text-sm">{result}</p>}
    </ModalShell>
  );
}

function SettingsModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api.getSettings({}) });
  const d = settings.data;
  const [marketplace, setMarketplace] = useState<string | null>(null);
  const [sellerId, setSellerId] = useState<string | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [refreshToken, setRefreshToken] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const [testAsin, setTestAsin] = useState("");
  const [catalog, setCatalog] = useState<ApiResponse<typeof api, "getCatalogItemTest"> | null>(null);

  const saveMut = useMutation({
    mutationFn: async () =>
      api.saveSettings({
        marketplace: marketplace ?? d?.marketplace ?? "US",
        sellerId: sellerId ?? d?.sellerId ?? "",
        clientId,
        clientSecret,
        refreshToken,
      }),
    onSuccess: () => {
      setClientId("");
      setClientSecret("");
      setRefreshToken("");
      setSavedNote(
        "已保存。凭据只保存在 ERP 后端、不会回显；凭据有改动时连接状态会重置，重新点「测试连接」验证。",
      );
      queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
    ...inlineError,
  });
  const testMut = useMutation({
    mutationFn: async () => api.testConnection({}),
    // Settle either way: the server records every test's outcome, so even
    // when this request itself is interrupted in transit, refetching the
    // settings shows the result the server actually recorded instead of
    // leaving the previous attempt's failure on screen.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["settings"] }),
  });
  const catalogMut = useMutation({
    mutationFn: async () => api.getCatalogItemTest({ asin: testAsin.trim() }),
    onSuccess: (res) => setCatalog(res),
    onError: () => setCatalog(null),
  });
  const resolveMut = useMutation({
    mutationFn: async () => api.resolveProductType({}),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["settings"] }),
  });

  const inputCls =
    "mt-0.5 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-sm";
  const test = testMut.data;
  const summary0 = catalog?.summaries?.[0] ?? null;
  const summaryText = (k: string) =>
    summary0 && typeof summary0[k] === "string" ? (summary0[k] as string) : "";

  return (
    <ModalShell title="亚马逊连接" onClose={onClose}>
      <div className="space-y-3">
        {d?.spApiConnected ? (
          <p className="rounded-[var(--radius)] border border-[var(--accent)] px-3 py-2 text-sm font-medium text-[var(--accent)]">
            SP-API 已连接：凭据已通过令牌交换和站点参与查询验证。
          </p>
        ) : (
          <p className="rounded-[var(--radius)] border border-[var(--warn)] px-3 py-2 text-sm">
            SP-API 尚未验证连接。卖家平台那边的自授权（「REDACTED_APP_NAME」授权给 REDACTED_SELLER_NAME）是否真正生效，最终以这里的测试为准：把开发者门户里的 LWA Client
            ID、Client Secret 和自授权得到的 Refresh Token
            粘贴到下面，保存后点「测试连接」——令牌交换和站点查询都通过，才会显示「已连接」；通过之前一律按未连接处理。凭据只保存在 ERP
            后端、永不回显，也不要发到聊天里。
          </p>
        )}
        {d?.lastTest && !test && (
          <p className="text-xs text-[var(--dim)]">
            上次测试：{d.lastTest.ok ? "成功" : "失败"} · {fmtTime(d.lastTest.at)} ·{" "}
            {d.lastTest.detail}
          </p>
        )}

        <div className="space-y-2">
          <label className="block text-xs text-[var(--dim)]">
            LWA Client ID{d?.clientIdSet ? "（已设置，留空 = 不改）" : "（未设置）"}
            <input
              aria-label="LWA Client ID"
              {...FIELDS.saveSettings.clientId}
              type="password"
              autoComplete="off"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder={d?.clientIdSet ? "已保存，粘贴新值可替换" : "amzn1.application-oa2-client.…"}
              className={`${inputCls} font-mono`}
            />
          </label>
          <label className="block text-xs text-[var(--dim)]">
            Client Secret{d?.clientSecretSet ? "（已设置，留空 = 不改）" : "（未设置）"}
            <input
              aria-label="Client Secret"
              {...FIELDS.saveSettings.clientSecret}
              type="password"
              autoComplete="off"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={d?.clientSecretSet ? "已保存，粘贴新值可替换" : "粘贴 Client Secret"}
              className={`${inputCls} font-mono`}
            />
          </label>
          <label className="block text-xs text-[var(--dim)]">
            Refresh Token{d?.refreshTokenSet ? "（已设置，留空 = 不改）" : "（未设置）"}
            <input
              aria-label="Refresh Token"
              {...FIELDS.saveSettings.refreshToken}
              type="password"
              autoComplete="off"
              value={refreshToken}
              onChange={(e) => setRefreshToken(e.target.value)}
              placeholder={d?.refreshTokenSet ? "已保存，粘贴新值可替换" : "Atzr|…（自授权后生成）"}
              className={`${inputCls} font-mono`}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs text-[var(--dim)]">
              站点 Marketplace
              <input
                aria-label="站点"
                {...FIELDS.saveSettings.marketplace}
                value={marketplace ?? d?.marketplace ?? ""}
                onChange={(e) => setMarketplace(e.target.value)}
                className={inputCls}
              />
            </label>
            <label className="block text-xs text-[var(--dim)]">
              卖家 ID
              <input
                aria-label="卖家 ID"
                {...FIELDS.saveSettings.sellerId}
                value={sellerId ?? d?.sellerId ?? ""}
                onChange={(e) => setSellerId(e.target.value)}
                placeholder="REDACTED_SELLER_ID"
                className={`${inputCls} font-mono`}
              />
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={saveMut.isPending || settings.isPending}
            onClick={() => saveMut.mutate()}
            className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {saveMut.isPending ? "保存中…" : "保存连接信息"}
          </button>
          <button
            type="button"
            disabled={testMut.isPending}
            onClick={() => testMut.mutate()}
            className="rounded-[var(--radius)] border border-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent)] disabled:opacity-50"
          >
            {testMut.isPending ? "测试中…" : "测试连接"}
          </button>
          {saveMut.error && (
            <span className="text-sm text-[var(--danger)]">{String(saveMut.error)}</span>
          )}
          {testMut.error && (
            <span className="text-sm text-[var(--danger)]">
              本次测试请求被中断（{String(testMut.error)}）——服务器可能已经完成测试，上方「上次测试」和连接状态已按服务器记录刷新，以那为准。
            </span>
          )}
        </div>
        {savedNote && <p className="text-xs text-[var(--dim)]">{savedNote}</p>}

        {test && (
          <div
            className={`rounded-[var(--radius)] border px-3 py-2 ${
              test.ok ? "border-[var(--accent)]" : "border-[var(--danger)]"
            }`}
          >
            <p
              className={`text-sm font-medium ${
                test.ok ? "text-[var(--accent)]" : "text-[var(--danger)]"
              }`}
            >
              {test.ok ? "连接成功" : "连接失败"} · {fmtTime(test.testedAt)}
            </p>
            <p className="mt-0.5 text-sm">{test.detail}</p>
            {test.marketplaces.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-xs">
                {test.marketplaces.map((m) => (
                  <li key={m.id} className="flex flex-wrap gap-x-2">
                    <span className="font-mono">{m.id}</span>
                    <span>
                      {m.name}（{m.countryCode}）
                    </span>
                    <span>{m.isParticipating ? "参与中" : "未参与"}</span>
                    {m.hasSuspendedListings && (
                      <span className="text-[var(--danger)]">有被暂停的刊登</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <section
          aria-label="目录只读测试"
          className="rounded-[var(--radius)] border border-[var(--border)] p-3"
        >
          <h3 className="text-sm font-semibold">目录只读测试（Catalog）</h3>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            填一个在售 ASIN，ERP 会用已存凭据从亚马逊目录拉它的属性、摘要、图片链接和父子关系（子体 ASIN 会带回父体 ASIN）给你核对。只读，不会写入或改动任何商品。
          </p>
          <div className="mt-2 flex gap-2">
            <input
              aria-label="测试 ASIN"
              {...FIELDS.getCatalogItemTest.asin}
              value={testAsin}
              onChange={(e) => setTestAsin(e.target.value)}
              placeholder="B0…"
              className="min-w-0 flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 font-mono text-sm"
            />
            <button
              type="button"
              disabled={catalogMut.isPending || testAsin.trim().length < 6}
              onClick={() => catalogMut.mutate()}
              className="rounded-[var(--radius)] bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            >
              {catalogMut.isPending ? "拉取中…" : "拉取目录信息"}
            </button>
          </div>
          {catalogMut.error && (
            <p className="mt-2 text-sm text-[var(--danger)]">拉取失败：{String(catalogMut.error)}</p>
          )}
          {catalog && !catalog.ok && (
            <p className="mt-2 text-sm text-[var(--danger)]">{catalog.error}</p>
          )}
          {catalog?.ok && (
            <div className="mt-2 space-y-2">
              {summary0 ? (
                <div className="text-sm">
                  <p className="font-medium">{summaryText("itemName") || "（无商品名）"}</p>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    {[
                      summaryText("brand") && `品牌 ${summaryText("brand")}`,
                      summaryText("manufacturer") && `厂商 ${summaryText("manufacturer")}`,
                      summaryText("modelNumber") && `型号 ${summaryText("modelNumber")}`,
                      summaryText("websiteDisplayGroup") &&
                        `类目 ${summaryText("websiteDisplayGroup")}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
              ) : (
                <p className="text-sm text-[var(--dim)]">目录没有返回摘要。</p>
              )}
              {catalog.images && catalog.images.length > 0 && (
                <div className="grid grid-cols-4 gap-2">
                  {catalog.images.map((im, i) => (
                    <figure key={`${im.variant}-${i}`} className="text-center">
                      <span className="flex aspect-square items-center justify-center overflow-hidden rounded border border-[var(--border)] bg-white">
                        <img
                          src={im.link}
                          alt={`${im.variant} 图片`}
                          className="h-full w-full object-contain"
                        />
                      </span>
                      <figcaption className="mt-0.5 text-[10px] text-[var(--dim)]">
                        {im.variant}
                        {im.width && im.height ? ` · ${im.width}×${im.height}` : ""}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              )}
              {catalog.relationships && catalog.relationships.length > 0 && (
                <div className="text-sm">
                  <p className="font-medium">父子关系（Relationships）</p>
                  <ul className="mt-0.5 space-y-0.5 text-xs text-[var(--dim)]">
                    {catalog.relationships.map((rel, i) => (
                      <li key={`${rel.type}-${i}`}>
                        <span className="font-mono">{rel.type || "（无类型）"}</span>
                        {rel.parentAsins.length > 0 &&
                          ` · 父体 ASIN：${rel.parentAsins.join("、")}`}
                        {rel.childAsins.length > 0 &&
                          ` · 子体 ASIN：${rel.childAsins.join("、")}`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {catalog.attributes && (
                <details>
                  <summary className="cursor-pointer text-xs text-[var(--accent)]">
                    查看全部属性（{Object.keys(catalog.attributes).length} 项）
                  </summary>
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-[var(--bg)] p-2 font-mono text-[11px]">
                    {JSON.stringify(catalog.attributes, null, 2)}
                  </pre>
                </details>
              )}
            </div>
          )}
        </section>

        <section
          aria-label="产品类型（提交用）"
          className="rounded-[var(--radius)] border border-[var(--border)] p-3"
        >
          <h3 className="text-sm font-semibold">产品类型（提交到亚马逊用）</h3>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            往亚马逊提交刊登内容前，要先定准包在美国站的产品类型。点下面按钮，ERP
            会用产品类型定义接口查 handbag / bag 的候选（查到 HANDBAG
            就用它，不靠猜），并把该类型对搜索词（generic_keyword）的条数/长度上限和必填属性一并存下来，预览和提交都按它走。这一步只读，不会提交任何东西。
          </p>
          {d?.productType ? (
            <p className="mt-2 text-sm">
              当前产品类型：<span className="font-mono font-semibold">{d.productType.name}</span>
              {d.productType.resolvedAt && (
                <span className="text-[var(--dim)]"> · 查询于 {fmtTime(d.productType.resolvedAt)}</span>
              )}
              {d.productType.genericKeywordMaxItems != null &&
                d.productType.genericKeywordMaxLength != null && (
                  <span className="block text-xs text-[var(--dim)]">
                    搜索词规则：最多 {d.productType.genericKeywordMaxItems} 条、每条 ≤{" "}
                    {d.productType.genericKeywordMaxLength} 字符
                  </span>
                )}
              {d.productType.missingRequired.length > 0 && (
                <span className="block text-xs text-[var(--dim)]">
                  定义还列有必填属性 {d.productType.missingRequired.join("、")}；提交走 PATCH 部分更新，只替换四个文本属性，不需要带上它们（预览里会逐个说明）。
                </span>
              )}
            </p>
          ) : (
            <p className="mt-2 text-sm text-[var(--warn)]">尚未查询产品类型，未查询前不能预览/提交。</p>
          )}
          <button
            type="button"
            disabled={resolveMut.isPending}
            onClick={() => resolveMut.mutate()}
            className="mt-2 rounded-[var(--radius)] bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {resolveMut.isPending ? "查询中…" : d?.productType ? "重新查询产品类型" : "查询包的产品类型"}
          </button>
          {resolveMut.error && (
            <p className="mt-2 text-sm text-[var(--danger)]">
              查询请求被中断（{String(resolveMut.error)}），请重试。
            </p>
          )}
          {resolveMut.data && (
            <div
              className={`mt-2 rounded-[var(--radius)] border px-3 py-2 ${
                resolveMut.data.ok ? "border-[var(--accent)]" : "border-[var(--danger)]"
              }`}
            >
              {resolveMut.data.ok ? (
                <p className="text-sm">
                  已定：<span className="font-mono font-semibold">{resolveMut.data.productType}</span>
                  {resolveMut.data.genericKeywordMaxItems != null && (
                    <span className="text-[var(--dim)]">
                      （搜索词最多 {resolveMut.data.genericKeywordMaxItems} 条 ×{" "}
                      {resolveMut.data.genericKeywordMaxLength} 字符）
                    </span>
                  )}
                </p>
              ) : (
                <p className="text-sm text-[var(--danger)]">{resolveMut.data.error}</p>
              )}
              {resolveMut.data.schemaNote && (
                <p className="mt-0.5 text-xs text-[var(--warn)]">{resolveMut.data.schemaNote}</p>
              )}
              {resolveMut.data.candidates.length > 0 && (
                <p className="mt-0.5 text-xs text-[var(--dim)]">
                  候选：{resolveMut.data.candidates.map((c) => c.name).join("、")}
                </p>
              )}
            </div>
          )}
        </section>

        <p className="text-xs text-[var(--dim)]">
          提交链路已经接通：详情页的「提交到亚马逊」和列表的「提交到亚马逊」批量面板会把已标记「待提交」的商品，用
          Listings 接口的 PATCH 部分更新把标题、五点、长描述、搜索词按上面的产品类型格式真正发到亚马逊——只替换这四个属性，亚马逊上已有的其他属性不动（亮点不在这次提交的四个字段里）。发送前先看预览：PATCH 请求体、搜索词拆分和逐个警告都列在那里。批量节奏是每批
          2 个、批间隔 10 秒（面板里可改），单个失败会跳过并记进失败汇总，不挡其他商品。每个商品的提交回执（submissionId、状态、亚马逊返回的问题）都记在它自己身上，可在详情页查状态、逐个重发。图片仍然只供查看：SP-API
          没有上传/删除图片文件的接口，这次提交也不动图片。
        </p>
      </div>
    </ModalShell>
  );
}
