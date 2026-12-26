import type { ReasoningEffort, Schedule, ScheduleTask } from "@harness/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { ThinkingChip, WebChip } from "./Composer.js";
import type { HarnessStore, Snapshot } from "./connection.js";
import { baseName, groupThreads, titleFrom } from "./format.js";
import { Icon, Spinner } from "./icons.js";
import { FolderMenu } from "./Start.js";
import {
  DAYS,
  daysText,
  EVERY_DAY,
  nextText,
  parseTime,
  RUN_TEXT,
  runTime,
  sameDays,
  WORK_DAYS,
} from "./schedule.js";
import { confirmAction, Menu, showError, useAutoHeight, useNow } from "./ui.js";

/** Сколько прошлых запусков видно сразу. */
const RUNS_SHORT = 3;

/** Страница «Расписание» (P6-02): задачи, которые агент запускает сам. */
export function SchedulePage({
  snap,
  store,
  onOpen,
}: {
  snap: Snapshot;
  store: HarnessStore;
  onOpen: (threadId: string) => void;
}) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const now = useNow(true, 30_000);
  const all = snap.schedules;
  const form = (task?: Schedule) => (
    <TaskForm
      key={task?.id ?? "new"}
      snap={snap}
      store={store}
      task={task}
      onClose={() => setEditing(null)}
    />
  );
  return (
    <section className="page" aria-label="Расписание">
      <div className="page-body">
        <header className="page-head">
          <h1>Расписание</h1>
          {editing === "new" || !all?.length ? null : (
            <button type="button" className="btn" onClick={() => setEditing("new")}>
              <Icon name="plus" size={15} /> Новая задача
            </button>
          )}
        </header>
        <p className="page-lead">
          Агент запускает эти задачи сам, пока Tulpar AI открыт и Mac не спит. Окно можно закрыть. Если Mac
          спал, задача запустится один раз после пробуждения. Всё, на что нужно разрешение, подождёт тебя.
        </p>
        {!all ? <p className="muted">Загружаю…</p> : null}
        {editing === "new" ? form() : null}
        {all && !all.length && editing !== "new" ? (
          <div className="tasks-empty">
            <p>Например: каждое утро сравнить цены, по пятницам собрать отчёт из файлов папки.</p>
            <button type="button" className="btn btn-primary" onClick={() => setEditing("new")}>
              Создать задачу
            </button>
          </div>
        ) : null}
        {all?.length ? (
          <ul className="tasks">
            {all.map((s) => (
              <li key={s.id}>
                {editing === s.id ? (
                  form(s)
                ) : (
                  <TaskRow task={s} now={now} store={store} onEdit={() => setEditing(s.id)} onOpen={onOpen} />
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

function TaskRow({
  task: s,
  now,
  store,
  onEdit,
  onOpen,
}: {
  task: Schedule;
  now: number;
  store: HarnessStore;
  onEdit: () => void;
  onOpen: (threadId: string) => void;
}) {
  const [all, setAll] = useState(false);
  const [starting, setStarting] = useState(false);
  const active = s.runs.some((r) => r.status === "running" || r.status === "waiting");
  const today = new Date(now);
  const start = async () => {
    setStarting(true);
    try {
      await store.runSchedule(s.id);
    } catch (e) {
      showError(e);
    } finally {
      setStarting(false);
    }
  };
  const remove = async () => {
    const ok = await confirmAction({
      title: `Удалить задачу «${s.title}»?`,
      text: "Она больше не запустится. Чаты прошлых запусков останутся, их найдёт поиск.",
      ok: "Удалить",
      danger: true,
    });
    if (ok) await store.removeSchedule(s.id).catch(showError);
  };
  return (
    <article className={`task-row${s.enabled ? "" : " off"}`}>
      <div className="task-main">
        <h2 title={s.text}>{s.title}</h2>
        <p className="muted">
          {daysText(s.days)} в {s.time} · <span title={s.cwd}>{baseName(s.cwd)}</span>
          {s.web ? " · интернет" : ""}
        </p>
        {!s.enabled ? (
          <p className="muted">Выключена</p>
        ) : s.held && !active ? (
          <p className="task-held">
            <Icon name="warn" size={14} /> {s.held.text}
          </p>
        ) : s.nextAt ? (
          <p className="muted">Следующий запуск: {nextText(s.nextAt, today)}</p>
        ) : null}
      </div>
      <div className="task-actions">
        <button
          type="button"
          className="text-btn"
          disabled={starting || active}
          title={active ? "Прошлый запуск ещё не закончен" : undefined}
          onClick={() => void start()}
        >
          Запустить сейчас
        </button>
        <Menu
          className="icon-btn"
          align="right"
          label={`Действия с задачей «${s.title}»`}
          items={[
            { key: "edit", label: "Изменить", onSelect: onEdit },
            { key: "remove", label: "Удалить", danger: true, onSelect: () => void remove() },
          ]}
        >
          <Icon name="more" />
        </Menu>
        <button
          type="button"
          role="switch"
          className="switch"
          aria-checked={s.enabled}
          aria-label={`Запускать «${s.title}» по расписанию`}
          title={s.enabled ? "Выключить" : "Включить"}
          onClick={() => void store.setScheduleEnabled(s.id, !s.enabled).catch(showError)}
        />
      </div>
      {s.runs.length ? (
        <div className="task-runs">
          {(all ? s.runs : s.runs.slice(0, RUNS_SHORT)).map((r) => (
            <button
              type="button"
              key={r.threadId}
              className={`task-run is-${r.status}${r.unseen ? " unseen" : ""}`}
              title={r.error ?? "Открыть чат этого запуска"}
              onClick={() => onOpen(r.threadId)}
            >
              {r.status === "running" ? <Spinner /> : <span className="dot" />}
              <span className="task-when">{runTime(r.at, today)}</span>
              <span>{RUN_TEXT[r.status]}</span>
            </button>
          ))}
          {s.runs.length > RUNS_SHORT ? (
            <button type="button" className="text-btn" onClick={() => setAll(!all)}>
              {all ? "Свернуть" : `Ещё ${s.runs.length - RUNS_SHORT}`}
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function TaskForm({
  snap,
  store,
  task,
  onClose,
}: {
  snap: Snapshot;
  store: HarnessStore;
  task: Schedule | undefined;
  onClose: () => void;
}) {
  const recent = useMemo(() => groupThreads(snap.threads).map((g) => g.folder), [snap.threads]);
  const [text, setText] = useState(task?.text ?? "");
  // своё поле, а не системное: то показывает «09:00 AM», если язык системы не русский
  const [typed, setTyped] = useState(task?.time ?? "09:00");
  const time = parseTime(typed);
  const [days, setDays] = useState<number[]>(task?.days ?? EVERY_DAY);
  const [cwd, setCwd] = useState<string | null>(task?.cwd ?? recent[0] ?? null);
  const [web, setWeb] = useState(task?.web ?? false);
  const [effort, setEffort] = useState<ReasoningEffort | undefined>(task?.effort);
  const [saving, setSaving] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(area, text);
  useEffect(() => area.current?.focus(), []);
  const missing = !text.trim()
    ? "Опиши задачу"
    : !cwd
      ? "Выбери папку"
      : !days.length
        ? "Выбери хотя бы один день"
        : !time
          ? "Укажи время, например 09:00"
          : null;
  const save = async () => {
    if (missing || !cwd || !time) return;
    setSaving(true);
    const next: ScheduleTask = {
      title: titleFrom(text),
      text: text.trim(),
      cwd,
      web,
      ...(effort ? { effort } : {}),
      time,
      days,
    };
    try {
      await store.saveSchedule(next, task?.id);
      onClose();
    } catch (e) {
      showError(e);
      setSaving(false);
    }
  };
  return (
    <form
      className="task-form"
      aria-label={task ? "Изменить задачу" : "Новая задача"}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <textarea
        ref={area}
        rows={2}
        value={text}
        aria-label="Что сделать"
        placeholder="Что сделать? Пиши подробно: переспросить будет некого"
        onChange={(e) => setText(e.target.value)}
      />
      <div className="task-when-row">
        <input
          className="task-time"
          value={typed}
          inputMode="numeric"
          maxLength={5}
          aria-label="Время"
          aria-invalid={!time}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={() => time && setTyped(time)}
        />
        <fieldset className="days" aria-label="Дни недели">
          {DAYS.map((name, i) => {
            const d = i + 1;
            const on = days.includes(d);
            return (
              <button
                key={name}
                type="button"
                aria-pressed={on}
                onClick={() => setDays(on ? days.filter((x) => x !== d) : [...days, d])}
              >
                {name}
              </button>
            );
          })}
        </fieldset>
        <button
          type="button"
          className="text-btn"
          onClick={() => setDays(sameDays(days, EVERY_DAY) ? WORK_DAYS : EVERY_DAY)}
        >
          {sameDays(days, EVERY_DAY) ? "Только будни" : "Каждый день"}
        </button>
        {time ? null : (
          <span className="task-bad" role="status">
            Время пишут так: 09:00
          </span>
        )}
      </div>
      <div className="task-form-foot">
        <FolderMenu cwd={cwd} recent={recent} onPick={setCwd} />
        <WebChip on={web} onChange={setWeb} />
        <ThinkingChip
          efforts={snap.model?.efforts}
          effort={effort ?? snap.model?.effort}
          onChange={setEffort}
        />
        <span className="spacer" />
        <button type="button" className="btn" onClick={onClose}>
          Отмена
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={Boolean(missing) || saving}
          title={missing ?? undefined}
        >
          {task ? "Сохранить" : "Создать"}
        </button>
      </div>
    </form>
  );
}
