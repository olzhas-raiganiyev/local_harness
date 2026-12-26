/**
 * Книга Excel для вкладки в приложении (0.21.0, U-05). Демон кладёт её в файл рядом с готовыми PDF
 * (`document/preview`), номера строк и столбцов — с нуля.
 */
export type CellValue = string | number | boolean | null;

/** Столбец, значение, номер вида, формула. */
export type WorkbookCell = [column: number, value: CellValue, look: number, formula?: string];

export interface CellLook {
  /** Формат числа, как в Excel: `#,##0.00`. */
  format?: string;
  bold?: boolean;
  italic?: boolean;
  /** Размер шрифта в пунктах, если не обычный. */
  size?: number;
  /** Цвета — RRGGBB. */
  ink?: string;
  fill?: string;
  align?: "left" | "center" | "right";
  wrap?: boolean;
}

export interface WorkbookSheet {
  name: string;
  hidden: boolean;
  rows: number;
  columns: number;
  /** Сколько строк и столбцов закреплено. */
  freeze: [rows: number, columns: number];
  /** Заданные размеры в пикселях; 0 — скрыто. */
  widths: Record<string, number>;
  heights: Record<string, number>;
  merges: Array<[row: number, column: number, lastRow: number, lastColumn: number]>;
  lines: Array<[row: number, cells: WorkbookCell[]]>;
  /** Показано не всё. */
  cut: boolean;
}

export interface Workbook {
  sheets: WorkbookSheet[];
  styles: CellLook[];
  /** Лист, на котором книгу сохранили. */
  active: number;
  /** Сколько в книге диаграмм: в таблице их не видно. */
  charts: number;
  /** У части формул нет значений. */
  stale: boolean;
  /** Даты считаются с 1904 года (старые книги с Mac). */
  epoch1904: boolean;
}
