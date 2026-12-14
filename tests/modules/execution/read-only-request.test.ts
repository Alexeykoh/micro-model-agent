import { describe, expect, it } from "vitest";
import {
  isReadOnlyRequest,
  nextReadOnlyIntent,
} from "../../../src/modules/execution/read-only-request";

describe("isReadOnlyRequest", () => {
  it("узнаёт обзор и объяснение", () => {
    expect(isReadOnlyRequest("пересмотри описания и условия задач")).toBe(true);
    expect(isReadOnlyRequest("покажи, что сломано в стилистике")).toBe(true);
    expect(isReadOnlyRequest("why does this test fail?")).toBe(true);
    expect(isReadOnlyRequest("F3TLCZ - задача выполнена?")).toBe(true);
    expect(isReadOnlyRequest("а по коду как, у нас все реализовано по этой задаче?")).toBe(true);
    expect(isReadOnlyRequest("покажи статус задачи")).toBe(true);
  });

  it("не считает read-only задачу с мутацией", () => {
    expect(isReadOnlyRequest("проверь и исправь стилистику")).toBe(false);
    expect(isReadOnlyRequest("добавь блок правил в описания")).toBe(false);
    expect(isReadOnlyRequest("update the task descriptions")).toBe(false);
    expect(isReadOnlyRequest("F3TLCZ — задача в Press F Tasks. Найди её и сделай.")).toBe(false);
    expect(isReadOnlyRequest("f3tlc — найди и приступай")).toBe(false);
    expect(isReadOnlyRequest("поправь роутер и перепиши форму")).toBe(false);
    expect(isReadOnlyRequest("доработай страницу и пересобери проект")).toBe(false);
  });

  it("не ловит подстроки вроде preview/checkbox как обзор", () => {
    expect(isReadOnlyRequest("preview mode settings")).toBe(false);
    expect(isReadOnlyRequest("checkbox state")).toBe(false);
  });
});

describe("nextReadOnlyIntent", () => {
  it("steering без глаголов сохраняет прежнее намерение", () => {
    expect(nextReadOnlyIntent(true, "я про фронтенд задачи")).toBe(true);
    expect(nextReadOnlyIntent(false, "я про фронтенд задачи")).toBe(false);
  });

  it("явная мутация переводит ход в рабочий режим", () => {
    expect(nextReadOnlyIntent(true, "теперь исправь стилистику")).toBe(false);
  });
});
