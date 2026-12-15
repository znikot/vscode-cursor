import type { PlanDocument, PlanTodoStatus } from "../plans/planFileFormat.ts";
import { newTodoId, planDisplayTitle, planHasPendingBuildWork } from "../plans/planFileFormat.ts";
import { hydratePlanMarkdown, renderPlanMarkdownHtml } from "./planMarkdown.ts";
import {
  cyclePlanTodoStatus,
  planTodoStatusIconClass,
} from "./planTodoStatus.ts";

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };

const vscode = acquireVsCodeApi();

const buildBtn = document.querySelector<HTMLButtonElement>("#buildBtn")!;
const planTitle = document.querySelector<HTMLElement>("#planTitle")!;
const todosRoot = document.querySelector<HTMLElement>("#todosRoot")!;
const bodyRoot = document.querySelector<HTMLElement>("#bodyRoot")!;

let doc: PlanDocument = { name: "Plan", overview: "", todos: [], body: "" };
let dragIndex: number | undefined;
let selectedTodoIndex: number | undefined;
let buildBusy = false;

function save(): void {
  vscode.postMessage({ type: "save", doc });
}

function updateBuildButton(): void {
  const canBuild = planHasPendingBuildWork(doc.todos);
  buildBtn.disabled = !canBuild || buildBusy;
  buildBtn.classList.toggle("busy", buildBusy);
  buildBtn.setAttribute("aria-busy", buildBusy ? "true" : "false");
  if (buildBusy) {
    buildBtn.innerHTML = `<span class="codicon codicon-loading build-btn-spinner" aria-hidden="true"></span>构建中…`;
  } else {
    buildBtn.textContent = "构建";
  }
}

function render(): void {
  const title = planDisplayTitle(doc);
  planTitle.textContent = title;
  planTitle.title = title;

  todosRoot.innerHTML = `
    <div class="plan">
      <div class="plan-title">Todos</div>
      <ul class="plan-todo-list"></ul>
    </div>
    <button type="button" class="ghost add-todo">添加待办</button>`;

  const list = todosRoot.querySelector<HTMLUListElement>(".plan-todo-list")!;
  doc.todos.forEach((todo, index) => {
    const row = document.createElement("li");
    row.className = `${todo.status}${selectedTodoIndex === index ? " selected" : ""}`;
    row.draggable = true;
    row.dataset.index = String(index);

    row.addEventListener("click", () => {
      selectedTodoIndex = selectedTodoIndex === index ? undefined : index;
      render();
    });

    row.addEventListener("dragstart", () => {
      dragIndex = index;
      row.classList.add("dragging");
    });
    row.addEventListener("dragend", () => {
      dragIndex = undefined;
      row.classList.remove("dragging");
    });
    row.addEventListener("dragover", (event) => {
      event.preventDefault();
    });
    row.addEventListener("drop", (event) => {
      event.preventDefault();
      const target = Number(row.dataset.index);
      if (dragIndex === undefined || Number.isNaN(target) || dragIndex === target) {
        return;
      }
      const next = [...doc.todos];
      const [moved] = next.splice(dragIndex, 1);
      if (!moved) {
        return;
      }
      next.splice(target, 0, moved);
      doc = { ...doc, todos: next };
      save();
      render();
    });

    const handle = document.createElement("span");
    handle.className = "todo-handle";
    handle.innerHTML = `<span class="codicon codicon-grabber" aria-hidden="true"></span>`;
    handle.setAttribute("aria-hidden", "true");

    const mark = document.createElement("button");
    mark.type = "button";
    mark.className = "plan-mark-btn";
    mark.innerHTML = `<span class="codicon ${planTodoStatusIconClass(todo.status)}" aria-hidden="true"></span>`;
    mark.title = "Cmd/Ctrl+点击切换状态";
    mark.setAttribute("aria-label", "切换待办状态");
    mark.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!event.metaKey && !event.ctrlKey) {
        return;
      }
      const todos = doc.todos.map((entry, i) =>
        i === index ? { ...entry, status: cyclePlanTodoStatus(entry.status) } : entry,
      );
      doc = { ...doc, todos };
      save();
      render();
    });

    const text = document.createElement("span");
    text.className = "todo-content";
    text.contentEditable = "true";
    text.textContent = todo.content;
    text.addEventListener("click", (event) => event.stopPropagation());
    text.addEventListener("blur", () => {
      const todos = doc.todos.map((entry, i) => (i === index ? { ...entry, content: text.textContent ?? "" } : entry));
      doc = { ...doc, todos };
      save();
    });

    const del = document.createElement("button");
    del.type = "button";
    del.className = "todo-delete";
    del.innerHTML = `<span class="codicon codicon-close" aria-hidden="true"></span>`;
    del.setAttribute("aria-label", "删除待办");
    del.addEventListener("click", (event) => {
      event.stopPropagation();
      doc = { ...doc, todos: doc.todos.filter((_, i) => i !== index) };
      save();
      render();
    });

    row.append(handle, mark, text, del);
    list.appendChild(row);
  });

  todosRoot.querySelector<HTMLButtonElement>(".add-todo")!.addEventListener("click", () => {
    doc = {
      ...doc,
      todos: [...doc.todos, { id: newTodoId(), content: "", status: "pending" as PlanTodoStatus }],
    };
    save();
    render();
  });

  bodyRoot.textContent = "";
  const parts: string[] = [];
  if (doc.overview) {
    parts.push(doc.overview);
  }
  if (doc.body) {
    parts.push(doc.body);
  }
  const md = document.createElement("div");
  md.className = "md plan-markdown";
  md.innerHTML =
    parts.length > 0 ? renderPlanMarkdownHtml(parts.join("\n\n")) : '<p class="plan-empty">暂无正文</p>';
  bodyRoot.appendChild(md);
  void hydratePlanMarkdown(md);
  updateBuildButton();
}

buildBtn.addEventListener("click", () => {
  if (buildBtn.disabled) {
    return;
  }
  vscode.postMessage({ type: "build" });
});

window.addEventListener("message", (event) => {
  const message = event.data as { type?: string; doc?: PlanDocument; busy?: boolean };
  if (message.type === "document" && message.doc) {
    doc = message.doc;
    render();
    return;
  }
  if (message.type === "buildBusy" && typeof message.busy === "boolean") {
    buildBusy = message.busy;
    updateBuildButton();
  }
});

vscode.postMessage({ type: "ready" });