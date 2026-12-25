import type { Item } from "@harness/protocol";
import { useMemo, useState } from "react";
import { FileChip, PlusMinus } from "./Files.js";
import { duration, plural } from "./format.js";
import { Icon, Spinner } from "./icons.js";
import { lostIn, lostTitle } from "./lost.js";
import { Markdown } from "./Markdown.js";
import { DiffTable } from "./ReviewPanel.js";
import { parseDiff } from "./review.js";
import { DECISION_LABEL, itemText } from "./state.js";
import { describeStep, plainAddress, planSteps, siteCard, stepOutput, toolArgs } from "./steps.js";
import { taskView } from "./task.js";
import { type Block, diffPreview, toolCount, type WorkEntry } from "./timeline.js";

type Work = Extract<Block, { type: "work" }>;
type ToolEntry = Extract<WorkEntry, { kind: "tool" }>;

/** Шаги агента: пока он работает — списком, потом — одной строкой, которую можно раскрыть. */
export function WorkBlock({ block }: { block: Work }) {
  const [open, setOpen] = useState(false);
  const steps = toolCount(block.entries);
  if (block.live) return <Steps entries={block.entries} live />;
  // прочитанные инструкции и ответы на запросы прятать под одну строку незачем
  if (!steps && !block.entries.some((e) => e.kind === "reasoning")) return <Steps entries={block.entries} />;
  const failed = block.entries.filter((e) => e.kind === "tool" && e.item.status === "failed").length;
  const time = block.ms >= 1000 ? ` ${duration(block.ms)}` : "";
  const label = steps ? `Работал${time} · ${plural(steps, "шаг", "шага", "шагов")}` : `Думал${time}`;
  return (
    <div className="work">
      <button type="button" className="work-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="ok">
          <Icon name="check" size={15} width={1.7} />
        </span>
        {label}
        {failed ? (
          <span className="muted"> · {plural(failed, "не вышел", "не вышли", "не вышли")}</span>
        ) : null}
        <Icon name="chev" size={13} />
      </button>
      {open ? <Steps entries={block.entries} /> : null}
    </div>
  );
}

function Steps({ entries, live = false }: { entries: WorkEntry[]; live?: boolean }) {
  const last = entries.at(-1);
  return (
    <div className="steps">
      {entries.map((e) =>
        e.kind === "tool" ? (
          <ToolStep key={e.id} entry={e} preview={live && e === last} />
        ) : (
          <OtherStep key={e.id} entry={e} />
        ),
      )}
    </div>
  );
}

function ToolStep({ entry, preview }: { entry: ToolEntry; preview: boolean }) {
  const { item, output, changes } = entry;
  const [open, setOpen] = useState(false);
  const v = describeStep(item);
  const lost = lostIn(item);
  const live = item.status === "running" || item.status === "pending";
  const rows = useMemo(() => changes.map((c) => ({ id: c.id, rows: parseDiff(c.diff ?? "") })), [changes]);
  const all = rows.flatMap((r) => r.rows);
  const sum = {
    additions: all.filter((r) => r.kind === "add" && !/^\+\+ /.test(r.text)).length,
    deletions: all.filter((r) => r.kind === "del" && !/^-- /.test(r.text)).length,
  };
  const peek = preview && !open ? diffPreview(changes.at(-1)?.diff) : [];
  return (
    <div className={`step step-${item.status}`}>
      <button type="button" className="step-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="step-icon">{live ? <Spinner /> : <Icon name={v.icon} size={15} />}</span>
        <span className="step-verb">{v.verb}</span>
        <span className="step-target">
          {v.target}
          {v.note ? ` · ${v.note}` : ""}
        </span>
        {lost ? <span className="step-lost">{lostTitle(lost).toLowerCase()}</span> : null}
        <PlusMinus {...sum} />
        <span className="step-time">{!live && (entry.ms ?? 0) >= 1000 ? duration(entry.ms ?? 0) : ""}</span>
      </button>
      {peek.length ? (
        <pre className="diff-peek">
          {peek.map((l, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: строки не переставляются
            <div key={i} className={l.startsWith("+") ? "add" : "del"}>
              {l}
            </div>
          ))}
        </pre>
      ) : null}
      {open ? (
        <div className="step-body">
          {all.length && item.status === "completed" ? null : <StepDetails item={item} output={output} />}
          {rows.map((r) => (r.rows.length ? <DiffTable key={r.id} rows={r.rows.filter(notHeader)} /> : null))}
        </div>
      ) : null}
    </div>
  );
}

const notHeader = (r: { kind: string; text: string }) =>
  !(r.kind === "add" && /^\+\+ /.test(r.text)) && !(r.kind === "del" && /^-- /.test(r.text));

/** Подробности шага: команда, вывод, картинки, которые увидела модель, отчёт помощника. */
function StepDetails({ item, output }: { item: ToolEntry["item"]; output: string }) {
  if (item.tool === "task") {
    const t = taskView(item, output);
    return (
      <>
        {t.meta ? <p className="muted">{t.meta}</p> : null}
        {t.trace.length ? <pre>{t.trace.join("\n")}</pre> : null}
        {t.report ? <Markdown text={t.report} /> : null}
      </>
    );
  }
  if (item.tool === "todo") return <PlanList item={item} />;
  const out = stepOutput(item, item.content ?? output);
  const args = toolArgs(item);
  const input =
    typeof args.command === "string" ? args.command : typeof args.path === "string" ? args.path : "";
  return (
    <>
      {input ? <pre className="step-input">{input}</pre> : null}
      {item.repaired ? <p className="muted">Вызов восстановлен из текста ответа.</p> : null}
      {out ? <pre>{out}</pre> : null}
      {!out && !input ? <p className="muted">Подробностей нет.</p> : null}
      {item.images?.length ? (
        <section className="file-chips" aria-label="Что увидела модель">
          {item.images.map((im, k) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: картинки готового вызова не меняются
            <FileChip key={k} path={im.file} name={`${im.width}×${im.height}`} />
          ))}
        </section>
      ) : null}
    </>
  );
}

function OtherStep({ entry }: { entry: Exclude<WorkEntry, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const i = entry.iv.item;
  if (entry.kind === "text") return <Markdown text={itemText(entry.iv)} />;
  if (i.type === "approvalRequest")
    return (
      <div className="step">
        <div className="step-row">
          <span className="step-icon">
            <Icon name="ask" size={15} />
          </span>
          <span className="step-verb">
            {i.decision === "accept" && i.action.chat
              ? "Разрешено до конца чата"
              : i.decision
                ? DECISION_LABEL[i.decision]
                : ""}
          </span>
          <span className="step-target">
            {i.action.kind === "network"
              ? plainAddress(i.action.detail ?? "")
              : i.action.kind === "site"
                ? siteCard(i.action).title.replace(/^Агент хочет /, "")
                : (i.action.detail ?? i.action.summary)}
          </span>
        </div>
      </div>
    );
  const thinking = i.type === "reasoning";
  const text = thinking ? itemText(entry.iv) : i.type === "instructions" ? i.text : "";
  return (
    <div className="step">
      <button type="button" className="step-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="step-icon">
          {thinking && !entry.iv.done ? <Spinner /> : <Icon name={thinking ? "eye" : "book"} size={15} />}
        </span>
        <span className="step-verb">
          {thinking ? (entry.iv.done ? "Подумал" : "Думает") : contextLabel(i)}
        </span>
        <span className="step-target">{thinking ? text.trim().split("\n").at(-1) : ""}</span>
      </button>
      {open ? (
        <div className="step-body">
          <pre>{text}</pre>
        </div>
      ) : null}
    </div>
  );
}

function contextLabel(i: Item): string {
  if (i.type !== "instructions") return "";
  if (i.kind === "snapshot")
    return `Прочитал инструкции: ${i.files.map((f) => f.path.split("/").at(-1)).join(", ")}`;
  return /^\[(Память обновилась|Навыки обновились)\]/.test(i.text)
    ? "Учёл новое в памяти и навыках"
    : "Учёл новые инструкции проекта";
}

function PlanList({ item }: { item: ToolEntry["item"] }) {
  return (
    <ol className="plan-list">
      {planSteps(item).map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: у пунктов плана нет своих id
        <li key={i} className={s.status}>
          <span className="step-icon">
            {s.status === "completed" ? (
              <span className="ok">
                <Icon name="check" size={15} width={1.8} />
              </span>
            ) : s.status === "in_progress" ? (
              <Spinner />
            ) : (
              <span className="plan-dot" />
            )}
          </span>
          {s.content}
        </li>
      ))}
    </ol>
  );
}

/** План агента, пока он работает. */
export function PlanCard({ item }: { item: ToolEntry["item"] }) {
  const steps = planSteps(item);
  return (
    <section className="plan" aria-label="План">
      <header>
        <h3>План</h3>
        <span className="muted">
          {steps.filter((s) => s.status === "completed").length} из {steps.length}
        </span>
      </header>
      <PlanList item={item} />
    </section>
  );
}
