const controls = document.getElementById("controls");
const fileInput = document.getElementById("file");
const fileName = document.getElementById("file-name");
const start = document.getElementById("start");
const startUpload = document.getElementById("start-upload");
const startPaste = document.getElementById("start-paste");
const startMessage = document.getElementById("start-message");
const workspace = document.getElementById("workspace");
const workspaceTitle = document.getElementById("workspace-title");
const editor = document.getElementById("scenario");
const method = document.getElementById("method");
const message = document.getElementById("message");
const totalCost = document.getElementById("total-cost");
const costValue = document.getElementById("cost-value");
const metrics = document.getElementById("metrics");
const tables = document.getElementById("tables");
const responseBlock = document.getElementById("response");
const jsonOutput = document.getElementById("json");
const costsTable = document.getElementById("costs-table");

const numbers = new Intl.NumberFormat("ru-RU", {
  maximumFractionDigits: 3,
});


function resetOutput(text = "") {
  message.textContent = text;
  message.classList.remove("error");
  totalCost.hidden = true;
  costValue.textContent = "";
  metrics.textContent = "";
  tables.replaceChildren();
  jsonOutput.textContent = "";
  responseBlock.hidden = true;
  responseBlock.open = false;
}


function showError(text) {
  message.textContent = text;
  message.classList.add("error");
}


function addTable(title, headers, rows, target = tables) {
  const panel = document.createElement("section");
  panel.className = "table-panel";
  const heading = document.createElement("h3");
  heading.textContent = title;

  const wrapper = document.createElement("div");
  wrapper.className = "table-wrap";
  wrapper.tabIndex = 0;
  wrapper.setAttribute("role", "region");
  wrapper.setAttribute("aria-label", title);

  const table = document.createElement("table");
  const head = table.createTHead().insertRow();

  for (const label of headers) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    head.append(cell);
  }

  const body = table.createTBody();

  for (const values of rows) {
    const row = body.insertRow();

    values.forEach((value, index) => {
      const cell = document.createElement(index === 0 ? "th" : "td");

      if (index === 0) {
        cell.scope = "row";
      }

      cell.textContent = typeof value === "number"
        ? numbers.format(value)
        : value;

      row.append(cell);
    });
  }

  wrapper.append(table);
  panel.append(heading, wrapper);
  target.append(panel);
  return panel;
}


function renderCostMatrix() {
  costsTable.replaceChildren();

  if (!editor.value.trim()) {
    const hint = document.createElement("p");
    hint.textContent = "Загрузите сценарий, чтобы увидеть матрицу тарифов.";
    costsTable.append(hint);
    return;
  }

  try {
    const scenario = JSON.parse(editor.value);

    if (!scenario || typeof scenario !== "object") {
      throw new Error("Ожидается объект сценария.");
    }

    const {depots, stations, costs} = scenario;

    if (!Array.isArray(depots) || depots.length === 0
        || !Array.isArray(stations) || stations.length === 0) {
      throw new Error("Нужны непустые массивы depots и stations.");
    }

    const validIds = [...depots, ...stations].every(
      item => item && typeof item.id === "string" && item.id.trim() !== "",
    );

    if (!validIds) {
      throw new Error("У каждой нефтебазы и АЗС должен быть id.");
    }

    const validCosts = Array.isArray(costs)
      && costs.length === depots.length
      && costs.every(row =>
        Array.isArray(row)
        && row.length === stations.length
        && row.every(value =>
          typeof value === "number"
          && Number.isFinite(value)
          && value >= 0,
        ),
      );

    if (!validCosts) {
      throw new Error("Проверь размеры costs и неотрицательность тарифов.");
    }

    addTable(
      "Матрица тарифов доставки, руб./м³",
      ["Нефтебаза / АЗС", ...stations.map(station => station.id)],
      depots.map((depot, i) => [depot.id, ...costs[i]]),
      costsTable,
    );
  } catch (error) {
    const hint = document.createElement("p");
    hint.textContent = "Таблица не показана: " + error.message;
    costsTable.append(hint);
  }
}


function showPlan(data, scenario) {
  message.textContent = data.message;
  costValue.textContent = numbers.format(data.total_cost) + " руб.";
  totalCost.hidden = false;

  if (data.metrics) {
    const info = data.metrics;

    metrics.textContent = "Режим: " + info.method
      + " · время решателя: "
      + numbers.format(info.solver_seconds * 1000)
      + " мс · итерации: " + info.iterations
      + " · crossover: " + info.crossover_iterations;
  }

  addTable(
    "План поставок, м³",
    ["Нефтебаза / АЗС", ...data.station_ids],
    data.depot_ids.map((id, i) => [id, ...data.deliveries[i]]),
  );

  addTable(
    "Нефтебазы, м³",
    ["Нефтебаза", "Отгружено", "Осталось"],
    data.depot_ids.map((id, i) => [
      id,
      data.summary.depot_shipped[i],
      data.summary.depot_remaining[i],
    ]),
  );

  const balanceTable = addTable(
    "Баланс топлива по АЗС за период, м³",
    [
      "АЗС",
      "Начальный остаток",
      "Потребление",
      "Поступило",
      "После поставки",
      "Остаток после потребления",
      "Страховой запас",
      "Вместимость",
    ],
    data.station_ids.map((id, j) => [
      id,
      scenario.stations[j].remaining,
      scenario.stations[j].demand,
      data.summary.station_received[j],
      data.summary.station_after_delivery[j],
      data.summary.station_remaining[j],
      scenario.stations[j].safety,
      scenario.stations[j].capacity,
    ]),
  );

  balanceTable.classList.add("table-panel--wide");
  const balanceNote = document.createElement("p");
  balanceNote.className = "balance-note";
  balanceNote.textContent = "После поставки = начальный остаток + поступление. "
    + "После потребления = после поставки − потребление.";
  balanceTable.append(balanceNote);
}


async function sendRequest(action) {
  resetOutput("Обработка запроса…");
  controls.disabled = true;

  try {
    if (!editor.value.trim()) {
      throw new Error("Загрузите файл сценария или вставьте JSON.");
    }

    const scenario = JSON.parse(editor.value);

    const url = action === "validate"
      ? "/api/validate"
      : "/api/optimize?method=" + encodeURIComponent(method.value);

    const response = await fetch(url, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(scenario),
    });

    const data = await response.json();

    jsonOutput.textContent = JSON.stringify(data, null, 2);
    responseBlock.hidden = false;

    if (!response.ok) {
      throw new Error(data.message || "Ошибка HTTP " + response.status);
    }

    if (action === "validate") {
      if (data.feasible) {
        message.textContent = "Задача выполнима."
          + "\nЗапас нефтебаз: "
          + numbers.format(data.total_stock)
          + " м³."
          + "\nТребуется поставить: "
          + numbers.format(data.total_required)
          + " м³.";
      } else {
        showError(
          "Задача невыполнима:\n"
          + data.violations.map(item => item.message).join("\n"),
        );
      }
    } else if (data.status === "optimal") {
      showPlan(data, scenario);
    } else {
      showError("Статус: " + data.status + "\n" + data.message);
    }
  } catch (error) {
    showError("Ошибка: " + error.message);
  } finally {
    controls.disabled = false;
  }
}


function openWorkspace(focusTarget) {
  start.hidden = true;
  workspace.hidden = false;
  focusTarget.focus();
}


async function readScenarioFile(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".json")) {
    return JSON.parse(await file.text());
  }
  if (!name.endsWith(".xlsx")) {
    throw new Error("Выберите файл .json или .xlsx.");
  }

  const body = new FormData();
  body.append("file", file);
  const response = await fetch("/api/import-xlsx", {method: "POST", body});
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.message || "Ошибка HTTP " + response.status);
  }
  return data;
}


startUpload.addEventListener("click", () => fileInput.click());
document.getElementById("choose-file").addEventListener("click", () => fileInput.click());
startPaste.addEventListener("click", () => openWorkspace(editor));


fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];

  if (!file || controls.disabled) {
    return;
  }

  const status = workspace.hidden ? startMessage : message;
  resetOutput();
  status.textContent = "Загрузка сценария…";
  status.classList.remove("error");
  controls.disabled = true;
  startUpload.disabled = true;
  startPaste.disabled = true;

  try {
    const scenario = await readScenarioFile(file);
    editor.value = JSON.stringify(scenario, null, 2);
    fileName.textContent = file.name;
    fileName.title = file.name;
    message.textContent =
      "Сценарий загружен. Можно проверить данные или рассчитать план.";
    renderCostMatrix();
    openWorkspace(workspaceTitle);
  } catch (error) {
    status.textContent = "Не удалось загрузить файл. " + error.message;
    status.classList.add("error");
  } finally {
    controls.disabled = false;
    startUpload.disabled = false;
    startPaste.disabled = false;
    fileInput.value = "";
  }
});


editor.addEventListener("input", () => {
  resetOutput("Данные изменены. Проверьте их или рассчитайте план заново.");
  renderCostMatrix();
});


method.addEventListener("change", () => {
  resetOutput("Режим изменён. Рассчитайте план заново.");
});


document.getElementById("validate").addEventListener("click", () => {
  sendRequest("validate");
});


document.getElementById("optimize").addEventListener("click", () => {
  sendRequest("optimize");
});

renderCostMatrix();
