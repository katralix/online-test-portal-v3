(() => {
  "use strict";

  const headings = ["i", "ii", "iii", "iv"];
  const headerPattern = /\b(?:list|column)\s*(?:[-–:]\s*)?(iv|iii|ii|i|[1-4])(?=\b|[^A-Za-z0-9])/gi;
  const markerPattern = /\[\[KATRALIX_TABLE_(\d+)\]\]/g;

  function isHeader(cells) {
    return cells.length >= 2 && cells.length <= 4 && cells.every((cell, i) => {
      const match = cell.trim().match(/^(?:list|column)\s*(?:[-–:]\s*)?(iv|iii|ii|i|[1-4])\b/i);
      return match && [headings[i], String(i + 1)].includes(match[1].toLowerCase());
    });
  }

  function validRows(rows) {
    const width = rows[0]?.length;
    return rows.length >= 2 && rows.length <= 20 && width >= 2 && width <= 4 &&
      rows.every(row => row.length === width && row.every(cell => cell.length <= 1000)) &&
      rows.some(row => row.some(cell => cell.trim()));
  }

  function table(rows) {
    return { rows, header: true, merges: [] };
  }

  function collector() {
    const tables = [];
    const warnings = [];
    return {
      tables,
      warnings,
      add(rows) {
        tables.push(table(rows));
        return "[[KATRALIX_TABLE_" + tables.length + "]]";
      }
    };
  }

  function extractWord(html, found) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    function read(node) {
      if (node.nodeType === 3) return node.nodeValue;
      if (node.nodeType !== 1) return "";
      if (node.tagName === "BR") return "\n";
      if (node.tagName === "TABLE") {
        const rows = Array.from(node.rows, row => Array.from(row.cells, cell =>
          cell.textContent.replace(/\s+/g, " ").trim()));
        if (isHeader(rows[0] || [])) {
          const plainGrid = Array.from(node.rows).every(row => Array.from(row.cells)
            .every(cell => cell.colSpan === 1 && cell.rowSpan === 1 && !cell.querySelector("table")));
          if (plainGrid && validRows(rows)) return "\n" + found.add(rows) + "\n";
          found.warnings.push("A Word matching table has merged or irregular cells. Check its extracted text and add the grid manually.");
        }
      }
      if (node.tagName === "OL") {
        const first = Number(node.getAttribute("start")) || 1;
        return "\n" + Array.from(node.children).map((item, index) => {
          const line = read(item).trim();
          return /^\s*(?:\d+[.)]|[A-D][.)])/i.test(line) ? line : (first + index) + ". " + line;
        }).join("\n") + "\n";
      }
      const content = Array.from(node.childNodes, read).join("");
      return /^(P|DIV|LI|TR|H[1-6])$/.test(node.tagName) ? content + "\n" :
        /^(TD|TH)$/.test(node.tagName) ? content + "\t" : content;
    }
    return read(doc.body);
  }

  function pdfLines(items) {
    const lines = [];
    for (const item of items) {
      if (typeof item.str !== "string" || !item.transform) continue;
      const [, , , , x, y] = item.transform;
      let line = lines[lines.length - 1];
      if (!line || Math.abs(line.y - y) > 3) {
        line = { y, parts: [], original: [[]] };
        lines.push(line);
      }
      if (item.str.trim()) line.parts.push({ text: item.str.trim(), x, width: item.width });
      line.original[line.original.length - 1].push(item.str);
      if (item.hasEOL) line.original.push([]);
    }
    return lines.map(line => ({
      parts: line.parts.sort((a, b) => a.x - b.x),
      text: line.original.filter(row => row.length).map(row => row.join(" ")).join("\n")
    }));
  }

  function headerColumns(parts) {
    let text = "";
    const offsets = [];
    for (const part of parts) {
      if (text) text += " ";
      offsets.push({ at: text.length, part });
      text += part.text;
    }
    const matches = [...text.matchAll(headerPattern)];
    const cells = matches.map((match, i) => text.slice(match.index, matches[i + 1]?.index).trim());
    if (matches[0]?.index !== 0 || !isHeader(cells)) return null;
    const positions = matches.map(match => offsets.find(offset => offset.at === match.index)?.part.x);
    return positions.every(Number.isFinite) && positions.every((x, i) => !i || x - positions[i - 1] >= 24)
      ? { cells, positions } : { cells, positions: null };
  }

  function splitCells(parts, positions) {
    const cells = positions.map(() => "");
    for (const part of parts) {
      let column = 0;
      while (column + 1 < positions.length && part.x >= positions[column + 1] - 9) column++;
      if (column + 1 < positions.length && Number.isFinite(part.width) &&
          part.x + part.width > positions[column + 1] + 6) return null;
      cells[column] += (cells[column] ? " " : "") + part.text;
    }
    return cells;
  }

  function itemLabel(cell) {
    return cell.match(/^\s*(?:\(([A-Za-z]{1,4}|\d{1,2})\)\s*|([A-Za-z]{1,4}|\d{1,2})[.)]\s*)/)?.slice(1)
      .find(Boolean)?.toLowerCase();
  }

  function itemSequence(labels) {
    const expected = { a: ["a", "b", "c", "d"], p: ["p", "q", "r", "s"],
      i: headings, "1": ["1", "2", "3", "4"] }[labels[0]];
    return expected && labels.every((label, i) => label === expected[i]);
  }

  function extractPDFPage(items, fallback, found) {
    const lines = pdfLines(items);
    const rendered = [];
    let changed = false;
    for (let i = 0; i < lines.length; i++) {
      const { parts, text } = lines[i];
      const header = headerColumns(parts);
      if (header) {
        const rows = header.positions ? lines.slice(i + 1, i + 5).map(line => splitCells(line.parts, header.positions)) : [];
        if (rows.length === 4 && rows.every(Boolean) && validRows([header.cells, ...rows]) &&
            header.cells.every((_, column) => itemSequence(rows.map(row => itemLabel(row[column]))))) {
          rendered.push(found.add([header.cells, ...rows]));
          i += 4;
          changed = true;
          continue;
        }
        found.warnings.push("A PDF matching table could not be detected confidently. Check its extracted text and add the grid manually.");
      }
      rendered.push(text);
    }
    return changed ? rendered.join("\n") : fallback;
  }

  function attach(question, found) {
    const matches = [...question.question.matchAll(markerPattern)];
    if (matches.length !== 1 || !found.tables[Number(matches[0][1]) - 1]) return null;
    question.table = found.tables[Number(matches[0][1]) - 1];
    question.question = question.question.replace(markerPattern, "").trim();
    return Number(matches[0][1]);
  }

  function readGrid(text) {
    const rows = text.replace(/\r/g, "").split("\n").map(row => row.split("\t"));
    if (!validRows(rows)) throw Error("Use tab-separated rows with 2–4 columns and 2–20 rows (including the header). Each cell can have up to 1000 characters.");
    return table(rows);
  }

  window.KatralixMatchImport = Object.freeze({ collector, extractWord, extractPDFPage, attach, readGrid, markerPattern });
})();
