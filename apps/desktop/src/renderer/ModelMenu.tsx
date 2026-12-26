import { APP_NAME, type ModelState } from "@harness/protocol";
import type { HarnessStore, Snapshot } from "./connection.js";
import { modelName } from "./format.js";
import { Icon, Spinner } from "./icons.js";
import { confirmAction, Menu, type MenuItem, showError } from "./ui.js";

type Model = ModelState["models"][number];

const STATUS: Record<Snapshot["status"], string> = {
  connecting: "подключаюсь…",
  online: "агент на связи",
  reconnecting: "связь потеряна, подключаюсь…",
  error: "ошибка связи",
};

const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0).replace(".", ",")} ГБ`;

/** Подпись модели в списке: загружена и с каким окном или сколько займёт памяти. */
export function modelHint(m: Model): string {
  if (m.loaded) return `загружена${m.window ? ` · окно ${Math.round(m.window / 1024)}K` : ""}`;
  return `не загружена${m.sizeBytes ? ` · займёт ${gigabytes(m.sizeBytes)}` : ""}`;
}

/** Две строки внизу слева: какая модель и что с ней. */
export function modelFoot(snap: Pick<Snapshot, "status" | "models">): { name: string; state: string } {
  const { status, models } = snap;
  if (status !== "online" || !models)
    return { name: models?.current ? modelName(models.current.key) : APP_NAME, state: STATUS[status] };
  if (models.loading) return { name: modelName(models.loading), state: "загружается…" };
  if (models.current) return { name: modelName(models.current.key), state: STATUS.online };
  // список пуст, если сервер не ответил
  return {
    name: "Нет модели",
    state: models.models.length ? "нажми, чтобы выбрать" : "LM Studio не отвечает",
  };
}

/** Выбор модели (D-090). Сама по себе модель не загружается: только отсюда и после подтверждения. */
export function ModelMenu({ snap, store, busy }: { snap: Snapshot; store: HarnessStore; busy: boolean }) {
  const { models } = snap;
  const foot = modelFoot(snap);
  const loading = Boolean(models?.loading);
  const choose = async (m: Model) => {
    if (m.key === models?.current?.key) return;
    if (!m.loaded) {
      const now = (models?.models ?? []).filter((x) => x.loaded).map((x) => modelName(x.key));
      const ok = await confirmAction({
        title: `Переключиться на ${modelName(m.key)}?`,
        text: `${now.length ? `LM Studio выгрузит ${now.join(" и ")} и загрузит` : "LM Studio загрузит"} ${modelName(m.key)}${m.sizeBytes ? ` (${gigabytes(m.sizeBytes)})` : ""}. Это займёт до пары минут.`,
        ok: "Переключиться",
      });
      if (!ok) return;
    }
    await store.switchModel(m.key);
  };
  const items: MenuItem[] = (models?.models ?? []).map((m) => ({
    key: m.key,
    label: modelName(m.key),
    hint: modelHint(m),
    checked: m.key === models?.current?.key,
    disabled: busy && m.key !== models?.current?.key,
    onSelect: () => void choose(m).catch(showError),
  }));
  return (
    <Menu
      className="foot-model"
      label={`Модель: ${foot.name}, ${foot.state}`}
      title={
        snap.error ??
        models?.problem ??
        (busy ? "Сменить модель можно, когда агент закончит" : "Выбрать модель")
      }
      up
      disabled={snap.status !== "online" || loading || items.length === 0}
      onOpen={() => void store.refreshModels()}
      items={items}
    >
      {loading ? (
        <Spinner />
      ) : (
        <span
          className={`dot status-${snap.status === "online" && !models?.current && models ? "error" : snap.status}`}
        />
      )}
      <span className="foot-text">
        <span>{foot.name}</span>
        <span className="muted">{foot.state}</span>
      </span>
      {items.length > 1 ? <Icon name="down" size={12} /> : null}
    </Menu>
  );
}
