// Демо: субтитры с эффектами поверх видео, целиком в браузере.
(function () {
  "use strict";

  // ---------- элементы ----------
  const startScreen = document.getElementById("start-screen");
  const mainScreen = document.getElementById("main-screen");
  const fileInput = document.getElementById("file-input");
  const fileInput2 = document.getElementById("file-input-2");
  const startError = document.getElementById("start-error");
  const mainError = document.getElementById("main-error");
  const video = document.getElementById("source-video");
  const canvas = document.getElementById("stage");
  // Превью: холст прозрачный, под ним видно само видео, сверху только надписи.
  const ctx = canvas.getContext("2d");
  // Сборка файла идёт на отдельном непрозрачном холсте, чтобы в ролике не было альфы.
  const exportCanvas = document.createElement("canvas");
  const exportCtx = exportCanvas.getContext("2d", { alpha: false });
  // Как удалось снять кадр: drawImage, bitmap или drawImage при скрытом видео.
  let frameMode = "drawImage";
  const linesInput = document.getElementById("lines-input");
  const linesCounter = document.getElementById("lines-counter");
  const ghostText = document.getElementById("ghost-text");
  const ghostEffect = document.getElementById("ghost-effect");
  const playBtn = document.getElementById("play-btn");
  const nextBtn = document.getElementById("next-btn");
  const repeatBtn = document.getElementById("repeat-btn");
  const undoBtn = document.getElementById("undo-btn");
  const moveUpBtn = document.getElementById("move-up");
  const moveDownBtn = document.getElementById("move-down");
  const moveLeftBtn = document.getElementById("move-left");
  const moveRightBtn = document.getElementById("move-right");
  const plateBtn = document.getElementById("plate-btn");
  const effectButtons = Array.prototype.slice.call(document.querySelectorAll(".effect-btn"));
  const timeLabel = document.getElementById("time-label");
  const exportPanel = document.getElementById("export-panel");
  const downloadBtn = document.getElementById("download-btn");
  const replayBtn = document.getElementById("replay-btn");
  const exportStatus = document.getElementById("export-status");
  const eventsList = document.getElementById("events-list");

  // ---------- шрифт ----------
  // Надписи рисуются шрифтом Unbounded (вес 700). Пока он не загружен, canvas
  // нарисовал бы запасной шрифт, поэтому до загрузки надписи не рисуем, а после — перерисовываем.
  const FONT_FAMILY = '"Unbounded", sans-serif';
  let fontReady = false;
  // Титр песни рисуется шрифтом Anton, как на макете MTV 00-х.
  const TITLE_FONT = '"Anton", "Arial Narrow", sans-serif';
  let titleFontReady = false;
  const fontLoading = (document.fonts && document.fonts.load)
    ? Promise.all([
        document.fonts.load('700 48px "Unbounded"'),
        document.fonts.load('500 24px "Unbounded"'),
        document.fonts.load('400 70px "Anton"').then(function () {
          titleFontReady = document.fonts.check('400 70px "Anton"');
          if (!titleFontReady) console.warn("Шрифт Anton не загрузился, титр будет запасным шрифтом");
        }).catch(function (e) {
          console.warn("Не удалось загрузить шрифт Anton", e);
        }),
      ]).then(function () {
        fontReady = document.fonts.check('700 48px "Unbounded"');
        if (!fontReady) console.warn("Шрифт Unbounded не загрузился, будет запасной шрифт");
        fontReady = true;
      }).catch(function (e) {
        console.warn("Не удалось загрузить шрифт Unbounded", e);
        fontReady = true;
      })
    : Promise.resolve().then(function () { fontReady = true; });

  // ---------- эффекты ----------
  // Длительности вдвое короче прежних (0.6 и 0.9 с): анимация в 2 раза быстрее.
  const EFFECTS = {
    0: { name: "без эффекта", duration: 0 },
    1: { name: "плавное появление", duration: 0.3 },
    2: { name: "выезд снизу", duration: 0.3 },
    3: { name: "печатная машинка", duration: 0.45 },
    4: { name: "выезд слева", duration: 0.3 },
    5: { name: "выезд справа", duration: 0.3 },
    6: { name: "увеличение", duration: 0.3 },
    7: { name: "выезд сверху", duration: 0.3 },
    8: { name: "проявление из размытия", duration: 0.35 },
    9: { name: "появление по словам", duration: 0.45 },
  };

  // ---------- сетка 5×5 ----------
  // 5 узлов по горизонтали и 5 по вертикали. Крайние узлы отстоят от края на 10% кадра,
  // поэтому шаг между соседними узлами 20% кадра = 1/4 рабочей области (от 10% до 90%).
  const GRID = [0.1, 0.3, 0.5, 0.7, 0.9];
  const LINE_DEFAULT = { ix: 2, iy: 4 };   // строка песни: по центру, внизу
  const TITLE_DEFAULT = { ix: 0, iy: 2 };  // титр: слева, узел сетки на 50% высоты — так плашка артиста целиком над нижней полосой, как на макете

  // ---------- состояние ----------
  let videoUrl = null;
  let lines = [];
  let title = null; // { artist, song } или null, если в поле нет блока с ---
  // Лента событий: { time, kind: "line"|"title", text, artist, song, lineIndex, ix, iy, x, y, effect, plate }
  // ix, iy — номера узлов сетки (0..4); x, y — их доли ширины и высоты кадра
  let events = [];
  let ghost = { ix: LINE_DEFAULT.ix, iy: LINE_DEFAULT.iy, effect: 1 };
  let plateOn = false;
  let exporting = false;
  let ended = false;

  // ---------- строки ----------
  function readLines() {
    const value = linesInput.value;
    const raw = value.split(/\r?\n/).map((s) => s.trim());
    // Один перевод строки в самом конце поля — обычный конец текста, а не пустая строка.
    // Два перевода строки подряд в конце остаются намеренной пустой строкой.
    if (/\r?\n$/.test(value) && raw.length && raw[raw.length - 1] === "") raw.pop();
    title = null;
    let rest = raw;
    const sep = raw.indexOf("---");
    if (sep >= 0) {
      const head = raw.slice(0, sep).filter((s) => s.length > 0);
      if (head.length >= 2) {
        // Первая строка — артист, вторая — название
        title = { artist: head[0], song: head[1] };
        rest = raw.slice(sep + 1);
      }
    }
    // Пустые строки внутри текста песни сохраняем: пустая строка — шаг «ничего не показывать».
    lines = rest.slice();
    if (lines.every((x) => x.length === 0)) lines = [];
    // Совсем пустой хвост после --- (только пустые строки и ничего больше) шагом не считаем.
  }

  // Лента показа: сначала титр (если задан), потом строки песни.
  function items() {
    const list = [];
    if (title) list.push({ kind: "title", artist: title.artist, song: title.song, text: title.song });
    for (const s of lines) list.push(s.length ? { kind: "line", text: s } : { kind: "blank", text: "" });
    return list;
  }

  // Повтор (Shift+пробел) — событие с repeat: true. Оно не двигает текст,
  // поэтому номер следующей строки — число событий без повторов.
  function nextLineIndex() {
    let n = 0;
    for (const ev of events) if (!ev.repeat) n++;
    return n;
  }

  function ghostItem() {
    const list = items();
    const i = nextLineIndex();
    return i < list.length ? list[i] : null;
  }

  function itemLabel(it) {
    if (it.kind === "title") return "Титр: " + it.song + " — " + it.artist;
    if (it.kind === "blank") return "пустая строка — надпись скроется";
    return it.text;
  }

  function defaultNode(kind) {
    return kind === "title" ? TITLE_DEFAULT : LINE_DEFAULT;
  }

  // Ставит призрак в место по умолчанию для того, что показывается следующим.
  function resetGhostPlace() {
    const g = ghostItem();
    const d = defaultNode(g ? g.kind : "line");
    ghost.ix = d.ix;
    ghost.iy = d.iy;
  }

  // ---------- рисование ----------
  function clamp(v, a, b) {
    return Math.min(b, Math.max(a, v));
  }

  function easeOut(p) {
    return 1 - Math.pow(1 - p, 3);
  }

  function fontSizeFor(w, h, ghostMode) {
    const base = Math.max(14, Math.round(h * 0.06));
    return ghostMode ? Math.max(10, Math.round(base * 0.62)) : base;
  }

  const TEXT_COLOR = "#fffaf2";
  const STROKE_COLOR = "rgba(20, 12, 8, 0.92)";
  const PLATE_COLOR = "rgba(8, 10, 16, 0.68)";
  const RULE_COLOR = "#ffe27a";
  const MAX_TEXT_WIDTH = 0.8; // длинная строка умещается в 80% ширины видео

  function setFont(c, weight, size) {
    c.font = weight + " " + size + "px " + FONT_FAMILY;
  }

  // Тонкая обводка, как на макете: около 1.4px при кегле 46px.
  function strokeWidth(size) {
    return Math.max(0.8, size * 0.03);
  }

  function roundRect(c, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  // Подбирает кегль: если строка шире 80% кадра, уменьшаем кегль, буквы не сжимаем.
  function fitSize(c, weight, size, text, limit, spacing) {
    setFont(c, weight, size);
    c.letterSpacing = spacing ? spacing + "px" : "0px";
    const tw = c.measureText(text).width;
    if (tw > limit && tw > 0) {
      size = Math.max(6, Math.floor(size * (limit / tw) * 100) / 100);
    }
    return size;
  }

  // Раскладка обычной строки: кегль, ширина текста, размеры подложки.
  function layoutLine(c, w, h, text, ghostMode) {
    let size = fontSizeFor(w, h, ghostMode);
    const padX = size * 0.6;
    const limit = w * MAX_TEXT_WIDTH - 2 * padX * 0 - strokeWidth(size);
    size = fitSize(c, 700, size, text, limit, 0);
    setFont(c, 700, size);
    const tw = c.measureText(text).width;
    return { size: size, tw: tw, padX: size * 0.6, padTop: size * 0.3, padBottom: size * 0.34 };
  }

  // Раскладка титра в стиле макета «MTV 00-х» (looks/title-styles/title-2.html).
  // Размеры макета при кадре 1280×720: название Anton 70px, артист Anton 30px.
  // u — масштаб: доля высоты кадра и уменьшение, если блок шире 80% кадра.
  function layoutTitle(c, w, h, song, artist, ghostMode) {
    const k = ghostMode ? 0.7 : 1;
    const artistText = artist.toLocaleUpperCase("ru-RU");
    const base = (h / 720) * k;
    function measure(u) {
      const songSize = 70 * u;
      const artistSize = 30 * u;
      c.font = "400 " + songSize + "px " + TITLE_FONT;
      c.letterSpacing = songSize * 0.02 + "px";
      const songW = c.measureText(song).width;
      c.font = "400 " + artistSize + "px " + TITLE_FONT;
      c.letterSpacing = artistSize * 0.14 + "px";
      const artistW = c.measureText(artistText).width;
      c.letterSpacing = "0px";
      // плашка названия: красная полоса 10 + отступ 20 + текст + отступ 26
      const songBoxW = (10 + 20 + 26) * u + songW;
      // плашка артиста: отступ 20 + текст + отступ 22
      const artistBoxW = (20 + 22) * u + artistW;
      return { songSize, artistSize, songW, artistW, songBoxW, artistBoxW, width: Math.max(songBoxW, artistBoxW) };
    }
    let u = base;
    let m = measure(u);
    const limit = w * MAX_TEXT_WIDTH;
    if (m.width > limit) {
      u = u * (limit / m.width);
      m = measure(u);
      if (m.width > limit) { u = u * (limit / m.width); m = measure(u); }
    }
    return Object.assign(m, {
      u: u, artistText: artistText,
      songBoxH: (8 + 70 + 10) * u,
      artistBoxH: (4 + 30 + 6) * u,
      gap: 6 * u,
    });
  }

  function titleHeight(L) {
    return L.songBoxH + L.gap + L.artistBoxH;
  }

  // Сколько символов строки показать при эффекте «печатная машинка» / «по словам».
  function revealText(text, effect, p) {
    if (effect === 3) {
      const chars = Array.from(text);
      return chars.slice(0, Math.ceil(p * chars.length)).join("");
    }
    if (effect === 9) {
      const words = text.split(/(\s+)/);
      const count = words.filter((s) => s.trim().length).length;
      const show = Math.ceil(p * count);
      let seen = 0;
      let out = "";
      for (const part of words) {
        if (part.trim().length) {
          seen++;
          if (seen > show) break;
        }
        out += part;
      }
      return out.replace(/\s+$/, "");
    }
    return text;
  }

  // Общие параметры эффекта: прозрачность, смещение, масштаб, размытие.
  function effectState(effect, p, size, w) {
    const s = { alpha: 1, dx: 0, dy: 0, scale: 1, blur: 0 };
    if (effect === 1) {
      s.alpha = p;
    } else if (effect === 2) {
      s.alpha = p;
      s.dy = (1 - easeOut(p)) * size * 1.4;
    } else if (effect === 4) {
      s.alpha = Math.min(1, p * 2);
      s.dx = -(1 - easeOut(p)) * w * 0.25;
    } else if (effect === 5) {
      s.alpha = Math.min(1, p * 2);
      s.dx = (1 - easeOut(p)) * w * 0.25;
    } else if (effect === 6) {
      s.alpha = Math.min(1, p * 1.5);
      s.scale = 0.3 + 0.7 * easeOut(p);
    } else if (effect === 7) {
      s.alpha = p;
      s.dy = -(1 - easeOut(p)) * size * 1.4;
    } else if (effect === 8) {
      s.alpha = p;
      s.blur = (1 - p) * size * 0.45;
    }
    return s;
  }

  function paintText(c, text, x, y, size, ghostMode) {
    if (ghostMode) {
      c.fillStyle = "#dbe4ff";
      c.shadowColor = "rgba(0,0,0,0.8)";
      c.shadowBlur = size * 0.3;
      c.fillText(text, x, y);
      c.shadowBlur = 0;
    } else {
      c.lineJoin = "round";
      c.strokeStyle = STROKE_COLOR;
      c.lineWidth = strokeWidth(size);
      c.shadowColor = "rgba(0,0,0,0.4)";
      c.shadowBlur = size * 0.22;
      c.shadowOffsetY = size * 0.065;
      c.strokeText(text, x, y);
      c.fillStyle = TEXT_COLOR;
      c.fillText(text, x, y);
      c.shadowBlur = 0;
      c.shadowOffsetY = 0;
    }
  }

  // Рисует одну строку. progress — доля эффекта от 0 до 1.
  // Одна и та же функция рисует и настоящую строку, и призрак, и в просмотре, и при сборке файла.
  function drawLine(c, w, h, text, x, y, effect, progress, ghostMode, plate) {
    const L = layoutLine(c, w, h, text, ghostMode);
    const size = L.size;
    const p = ghostMode ? 1 : clamp(progress, 0, 1);
    const st = ghostMode ? effectState(0, 1, size, w) : effectState(effect, p, size, w);
    const shown = ghostMode ? text : revealText(text, effect, p);

    // Центр строки держим так, чтобы подложка и обводка не вылезли за 80% ширины
    const halfBox = L.tw / 2 + (plate ? L.padX : strokeWidth(size));
    const cx = clamp(x * w, Math.min(w / 2, halfBox + w * 0.02), Math.max(w / 2, w - halfBox - w * 0.02)) + st.dx;
    const cy = y * h + st.dy;

    c.save();
    c.globalAlpha = ghostMode ? 0.75 : st.alpha;
    if (st.blur > 0.2) c.filter = "blur(" + st.blur.toFixed(2) + "px)";
    c.translate(cx, cy);
    c.scale(st.scale, st.scale);
    c.textAlign = "center";
    c.textBaseline = "middle";

    if (plate) {
      c.save();
      c.shadowBlur = 0;
      c.fillStyle = PLATE_COLOR;
      roundRect(c, -L.tw / 2 - L.padX, -size * 0.5 - L.padTop, L.tw + 2 * L.padX, size + L.padTop + L.padBottom, size * 0.28);
      c.fill();
      c.restore();
    }

    setFont(c, 700, size);
    if (effect === 3 || effect === 9) {
      // Печать и слова: показываем начало, но место строки считаем по полному тексту
      c.textAlign = "left";
      paintText(c, shown, -L.tw / 2, 0, size, ghostMode);
    } else {
      paintText(c, shown, 0, 0, size, ghostMode);
    }

    if (ghostMode) {
      c.strokeStyle = "rgba(190, 205, 255, 0.9)";
      c.lineWidth = Math.max(1, size * 0.06);
      c.setLineDash([size * 0.3, size * 0.2]);
      const extra = plate ? L.padX : size * 0.35;
      const top = plate ? size * 0.5 + L.padTop + size * 0.15 : size * 0.75;
      const bottom = plate ? size * 0.5 + L.padBottom + size * 0.15 : size * 0.75;
      c.strokeRect(-L.tw / 2 - extra, -top, L.tw + 2 * extra, top + bottom);
    }
    c.restore();
    c.filter = "none";
  }

  function glossOverlay(c, x, y, w, h, stops) {
    const g = c.createLinearGradient(0, y, 0, y + h);
    for (const [at, color] of stops) g.addColorStop(at, color);
    c.fillStyle = g;
    c.fillRect(x, y, w, h);
  }

  // Рисует титр в стиле MTV 00-х: глянцевая серебристая плашка с тёмным названием
  // и красной полосой слева, под ней оранжевая глянцевая плашка артиста.
  // Блок выровнен по левому краю в точке x, по вертикали центр блока в точке y.
  function drawTitle(c, w, h, song, artist, x, y, effect, progress, ghostMode, plate) {
    const L = layoutTitle(c, w, h, song, artist, ghostMode);
    const u = L.u;
    const size = L.songSize;
    const p = ghostMode ? 1 : clamp(progress, 0, 1);
    const st = ghostMode ? effectState(0, 1, size, w) : effectState(effect, p, size, w);
    const total = titleHeight(L);

    let left = x * w;
    if (left < w * 0.02) left = w * 0.02;
    if (left + L.width > w * 0.98) left = w * 0.98 - L.width;
    left += st.dx;
    const cy = y * h + st.dy;

    let shownSong = song;
    let shownArtist = L.artistText;
    if (!ghostMode && (effect === 3 || effect === 9)) {
      const songShare = songShareOf(song, artist);
      if (p < songShare) {
        shownSong = revealText(song, effect, p / songShare);
        shownArtist = "";
      } else {
        shownArtist = revealText(L.artistText, effect, (p - songShare) / (1 - songShare));
      }
    }
    const artistVisible = shownArtist.length > 0 || ghostMode || !(effect === 3 || effect === 9) || p >= songShareOf(song, artist);

    c.save();
    c.globalAlpha = ghostMode ? 0.75 : st.alpha;
    if (st.blur > 0.2) c.filter = "blur(" + st.blur.toFixed(2) + "px)";
    c.translate(left, cy);
    c.scale(st.scale, st.scale);
    c.textAlign = "left";
    c.textBaseline = "alphabetic";

    const top = -total / 2;

    // --- плашка названия ---
    c.save();
    c.shadowColor = "rgba(0,0,0,0.45)";
    c.shadowBlur = 18 * u;
    c.shadowOffsetY = 6 * u;
    const silver = c.createLinearGradient(0, 0, L.songBoxW, 0);
    silver.addColorStop(0, "#f4f6fb");
    silver.addColorStop(0.5, "#c9d3e6");
    silver.addColorStop(1, "#eef1f8");
    c.fillStyle = silver;
    c.fillRect(0, top, L.songBoxW, L.songBoxH);
    c.restore();
    glossOverlay(c, 0, top, L.songBoxW, L.songBoxH, [
      [0, "rgba(255,255,255,0.95)"],
      [0.46, "rgba(255,255,255,0.35)"],
      [0.47, "rgba(255,255,255,0)"],
      [1, "rgba(0,0,0,0.08)"],
    ]);
    c.fillStyle = "#ff3b1f";
    c.fillRect(0, top, 10 * u, L.songBoxH);

    // Название: тёмный вертикальный градиент по буквам
    c.font = "400 " + L.songSize + "px " + TITLE_FONT;
    c.letterSpacing = L.songSize * 0.02 + "px";
    const textX = 30 * u;
    // Базовая линия: в CSS при line-height 1 текст стоит в строке высотой 70px после отступа 8px.
    const m = c.measureText("Hg");
    const asc = m.fontBoundingBoxAscent || L.songSize * 0.8;
    const desc = m.fontBoundingBoxDescent || L.songSize * 0.2;
    const lineTop = top + 8 * u;
    const baseline = lineTop + (L.songSize - (asc + desc)) / 2 + asc;
    const ink = c.measureText(song);
    const inkTop = baseline - (ink.actualBoundingBoxAscent || L.songSize * 0.72);
    const inkBottom = baseline + (ink.actualBoundingBoxDescent || 0);
    const tg = c.createLinearGradient(0, inkTop, 0, Math.max(inkBottom, inkTop + 1));
    tg.addColorStop(0, "#2b2f3a");
    tg.addColorStop(0.55, "#0b0c12");
    tg.addColorStop(1, "#3a3f4d");
    c.fillStyle = tg;
    c.fillText(shownSong, textX, baseline);
    c.letterSpacing = "0px";

    // --- плашка артиста ---
    const aTop = top + L.songBoxH + L.gap;
    if (artistVisible) {
      c.save();
      c.shadowColor = "rgba(0,0,0,0.45)";
      c.shadowBlur = 14 * u;
      c.shadowOffsetY = 5 * u;
      const orange = c.createLinearGradient(0, 0, L.artistBoxW, 0);
      orange.addColorStop(0, "#ff3b1f");
      orange.addColorStop(1, "#ff7a1a");
      c.fillStyle = orange;
      c.fillRect(0, aTop, L.artistBoxW, L.artistBoxH);
      c.restore();
      glossOverlay(c, 0, aTop, L.artistBoxW, L.artistBoxH, [
        [0, "rgba(255,255,255,0.45)"],
        [0.48, "rgba(255,255,255,0.05)"],
        [0.49, "rgba(0,0,0,0.12)"],
        [1, "rgba(0,0,0,0.25)"],
      ]);
      c.font = "400 " + L.artistSize + "px " + TITLE_FONT;
      c.letterSpacing = L.artistSize * 0.14 + "px";
      const am = c.measureText("Hg");
      const aAsc = am.fontBoundingBoxAscent || L.artistSize * 0.8;
      const aDesc = am.fontBoundingBoxDescent || L.artistSize * 0.2;
      const aBase = aTop + 4 * u + (L.artistSize - (aAsc + aDesc)) / 2 + aAsc;
      c.fillStyle = "#ffffff";
      c.fillText(shownArtist, 20 * u, aBase);
      c.letterSpacing = "0px";
    }

    if (ghostMode) {
      c.strokeStyle = "rgba(190, 205, 255, 0.9)";
      c.lineWidth = Math.max(1, size * 0.05);
      c.setLineDash([size * 0.3, size * 0.2]);
      const g = size * 0.2;
      c.strokeRect(-g, top - g, L.width + 2 * g, total + 2 * g);
    }
    c.restore();
    c.filter = "none";
  }

  function songShareOf(song, artist) {
    return song.length / Math.max(1, song.length + artist.length);
  }

  function drawItem(c, w, h, it, x, y, effect, progress, ghostMode, plate) {
    if (!fontReady) return;
    if (it.kind === "blank") return;
    if (it.kind === "title") drawTitle(c, w, h, it.song, it.artist, x, y, effect, progress, ghostMode, plate);
    else drawLine(c, w, h, it.text, x, y, effect, progress, ghostMode, plate);
  }

  // Какая настоящая строка видна в момент t: последняя, появившаяся не позже t.
  function activeEventAt(t) {
    let found = null;
    for (const ev of events) {
      if (ev.time <= t + 1e-6) found = ev;
      else break;
    }
    return found;
  }

  function drawCaptions(c, w, h, t, showGhost) {
    const ev = activeEventAt(t);
    if (ev && ev.kind !== "blank") {
      const dur = EFFECTS[ev.effect].duration;
      const progress = dur > 0 ? (t - ev.time) / dur : 1;
      drawItem(c, w, h, ev, ev.x, ev.y, ev.effect, progress, false, plateOn);
    }
    if (showGhost) {
      const g = ghostItem();
      if (g !== null && g.kind !== "blank") {
        const gx = GRID[ghost.ix];
        let gy = GRID[ghost.iy];
        // Если призрак стоит там же, где текущая строка, рисуем его на соседний узел выше,
        // иначе они накладываются и призрак не прочитать. Место появления не меняется.
        if (ev && ev.kind !== "blank" && ev.ix === ghost.ix && ev.iy === ghost.iy) {
          gy = ghost.iy > 0 ? GRID[ghost.iy - 1] : GRID[ghost.iy + 1];
        }
        drawItem(c, w, h, g, gx, gy, ghost.effect, 1, true, plateOn);
      }
    }
  }

  function frameLooksBlank(c, w, h) {
    const pts = [
      [0.5, 0.5],
      [0.25, 0.3],
      [0.75, 0.35],
      [0.4, 0.7],
    ];
    try {
      for (let i = 0; i < pts.length; i++) {
        const d = c.getImageData(Math.floor(w * pts[i][0]), Math.floor(h * pts[i][1]), 1, 1).data;
        if (d[0] + d[1] + d[2] > 24) return false;
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function paintVideoByDrawImage(c, source, w, h) {
    if (!source || !source.videoWidth) return;
    try {
      c.drawImage(source, 0, 0, w, h);
    } catch (e) {
      console.warn("Кадр видео не скопировался в холст", e);
    }
  }

  async function paintVideoFrame(c, source, w, h) {
    c.fillStyle = "#000";
    c.fillRect(0, 0, w, h);
    if (!source || !source.videoWidth) return false;

    if (frameMode === "bitmap" && window.createImageBitmap) {
      try {
        const bmp = await createImageBitmap(source);
        c.drawImage(bmp, 0, 0, w, h);
        bmp.close();
        if (!frameLooksBlank(c, w, h)) return true;
      } catch (e) {
        console.warn("createImageBitmap не дал кадр", e);
      }
    }

    if (frameMode === "hidden") video.classList.add("is-export-hidden");
    paintVideoByDrawImage(c, source, w, h);
    if (frameMode === "hidden") video.classList.remove("is-export-hidden");
    if (!frameLooksBlank(c, w, h)) return true;

    if (frameMode === "drawImage" && window.createImageBitmap) {
      try {
        const bmp = await createImageBitmap(source);
        c.fillStyle = "#000";
        c.fillRect(0, 0, w, h);
        c.drawImage(bmp, 0, 0, w, h);
        bmp.close();
        if (!frameLooksBlank(c, w, h)) {
          frameMode = "bitmap";
          return true;
        }
      } catch (e) {
        console.warn("createImageBitmap не дал кадр", e);
      }
    }

    if (frameMode !== "hidden") {
      video.classList.add("is-export-hidden");
      c.fillStyle = "#000";
      c.fillRect(0, 0, w, h);
      paintVideoByDrawImage(c, source, w, h);
      video.classList.remove("is-export-hidden");
      if (!frameLooksBlank(c, w, h)) {
        frameMode = "hidden";
        return true;
      }
    }
    return false;
  }

  function renderPreview() {
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (!video.videoWidth) return;
    // Кадры показывает сам элемент video под прозрачным холстом.
    drawCaptions(ctx, w, h, video.currentTime, !ended && !exporting);
  }

  function loop() {
    if (!exporting) renderPreview();
    updateTime();
    requestAnimationFrame(loop);
  }

  // ---------- интерфейс ----------
  function fmt(t) {
    if (!isFinite(t)) return "0:00";
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    return m + ":" + String(s).padStart(2, "0");
  }

  function updateTime() {
    timeLabel.textContent = fmt(video.currentTime) + " / " + fmt(video.duration);
    if (!exporting) {
      repeatBtn.disabled = !activeEventAt(video.currentTime);
    }
  }

  function updateGhostStrip() {
    const g = ghostItem();
    if (g === null) {
      ghostText.textContent = items().length ? "строки закончились" : "вставьте строки в поле текста";
      ghostEffect.textContent = "";
    } else {
      ghostText.textContent = itemLabel(g);
      ghostEffect.textContent = ghost.effect + " · " + EFFECTS[ghost.effect].name + (plateOn ? " · подложка" : "");
    }
    const done = events.length;
    linesCounter.textContent =
      (title ? "Титр: «" + title.song + "» — " + title.artist + ". " : "") +
      "Строк: " + lines.filter((s) => s.length > 0).length + ", показано: " + done + (title ? " (вместе с титром)" : "");
  }

  function updateEventsList() {
    eventsList.innerHTML = "";
    if (!events.length) {
      const li = document.createElement("li");
      li.className = "events-empty";
      li.textContent = "Пока пусто";
      eventsList.appendChild(li);
      return;
    }
    for (const ev of events) {
      const li = document.createElement("li");
      const rep = ev.repeat ? "повтор: " : "";
      if (ev.kind === "blank") {
        li.textContent = fmtPrecise(ev.time) + " — " + rep + "пустая строка, надпись скрыта";
        eventsList.appendChild(li);
        continue;
      }
      li.textContent =
        fmtPrecise(ev.time) + " — " + rep + (ev.kind === "title" ? "титр " : "") + "«" + itemLabel(ev).replace(/^Титр: /, "") + "», место " +
        Math.round(ev.x * 100) + "% / " + Math.round(ev.y * 100) + "%, эффект " +
        ev.effect + " (" + EFFECTS[ev.effect].name + ")" + (ev.plate ? ", с подложкой" : "");
      eventsList.appendChild(li);
    }
  }

  function fmtPrecise(t) {
    return fmt(t) + "." + String(Math.floor((t % 1) * 10));
  }

  function updateButtons() {
    playBtn.textContent = video.paused ? "▶ Пуск" : "❚❚ Пауза";
    playBtn.disabled = exporting;
    undoBtn.disabled = events.length === 0 || exporting;
    nextBtn.disabled = ghostItem() === null || exporting;
    repeatBtn.disabled = !activeEventAt(video.currentTime) || exporting;
    downloadBtn.disabled = exporting;
    const canMove = ghostItem() !== null && !exporting;
    moveUpBtn.disabled = !canMove;
    moveDownBtn.disabled = !canMove;
    moveLeftBtn.disabled = !canMove;
    moveRightBtn.disabled = !canMove;
    plateBtn.disabled = exporting;
    plateBtn.setAttribute("aria-pressed", plateOn ? "true" : "false");
    plateBtn.classList.toggle("is-on", plateOn);
    plateBtn.textContent = plateOn ? "Подложка: вкл" : "Подложка";
    for (const btn of effectButtons) {
      const n = Number(btn.getAttribute("data-effect"));
      btn.disabled = exporting;
      btn.classList.toggle("is-on", ghost.effect === n);
      btn.setAttribute("aria-pressed", ghost.effect === n ? "true" : "false");
    }
  }

  function refresh() {
    updateGhostStrip();
    updateEventsList();
    updateButtons();
    renderPreview();
  }

  function showError(el, msg) {
    el.textContent = msg;
    el.hidden = !msg;
  }

  // ---------- загрузка видео ----------
  function loadFile(file) {
    if (!file) return;
    if (file.type && !file.type.startsWith("video/")) {
      const el = mainScreen.hidden ? startError : mainError;
      showError(el, "Это не похоже на видеофайл.");
      return;
    }
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    videoUrl = URL.createObjectURL(file);
    events = [];
    ghost = { ix: LINE_DEFAULT.ix, iy: LINE_DEFAULT.iy, effect: 1 };
    ended = false;
    exportPanel.hidden = true;
    exportStatus.textContent = "";
    showError(startError, "");
    showError(mainError, "");
    video.src = videoUrl;
    video.playsInline = true;
    video.controls = false;
    video.disablePictureInPicture = true;
    // Сцена должна быть видимой до загрузки: иначе часть телефонов не открывает ролик.
    startScreen.hidden = true;
    mainScreen.hidden = false;
    video.load();
  }

  video.addEventListener("loadedmetadata", function () {
    const w = video.videoWidth || 1280;
    const h = video.videoHeight || 720;
    canvas.width = w;
    canvas.height = h;
    exportCanvas.width = w;
    exportCanvas.height = h;
    frameMode = "drawImage";
    startScreen.hidden = true;
    mainScreen.hidden = false;
    readLines();
    resetGhostPlace();
    refresh();
    showFirstFrame();
  });

  video.addEventListener("loadeddata", function () {
    if (!exporting) renderPreview();
  });

  video.addEventListener("error", function () {
    const el = mainScreen.hidden ? startError : mainError;
    showError(el, "Браузер не смог открыть это видео. Попробуйте MP4 (H.264) или WebM.");
  });

  video.addEventListener("play", updateButtons);
  video.addEventListener("pause", updateButtons);

  video.addEventListener("ended", function () {
    ended = true;
    exportPanel.hidden = false;
    refresh();
  });

  video.addEventListener("seeked", function () {
    if (!exporting) renderPreview();
  });

  fileInput.addEventListener("change", function () {
    loadFile(fileInput.files[0]);
    fileInput.value = "";
  });
  fileInput2.addEventListener("change", function () {
    loadFile(fileInput2.files[0]);
    fileInput2.value = "";
  });

  linesInput.addEventListener("input", function () {
    const hadTitle = !!title;
    readLines();
    if (!events.length && hadTitle !== !!title) resetGhostPlace();
    refresh();
  });

  // ---------- действия ----------
  function togglePlay() {
    if (exporting) return;
    if (video.ended) {
      replay();
      return;
    }
    if (video.paused) {
      video.play().catch(function (e) {
        showError(mainError, "Не удалось запустить видео: " + e.message);
      });
    } else {
      video.pause();
    }
  }

  function showNextLine() {
    if (exporting) return;
    const g = ghostItem();
    if (g === null) return;
    events.push({
      time: video.currentTime,
      kind: g.kind,
      text: g.text,
      artist: g.artist,
      song: g.song,
      lineIndex: nextLineIndex(),
      ix: ghost.ix,
      iy: ghost.iy,
      x: GRID[ghost.ix],
      y: GRID[ghost.iy],
      effect: ghost.effect,
      plate: plateOn,
    });
    // После титра первая строка песни встаёт на своё место по умолчанию (по центру внизу),
    // дальше призрак наследует место и эффект предыдущей строки.
    const next = ghostItem();
    // Если между титром и первой строкой песни есть пустые строки, место по умолчанию
    // для строки песни ставим, когда пустые строки пройдены.
    const noLineYet = !events.some((e) => e.kind === "line");
    if ((g.kind === "title" || (g.kind === "blank" && title && noLineYet)) && next && next.kind === "line") {
      ghost.ix = LINE_DEFAULT.ix;
      ghost.iy = LINE_DEFAULT.iy;
    }
    refresh();
  }

  // Shift+пробел: ещё раз записать то, что сейчас показано над видео,
  // в текущий момент, в текущем месте призрака и с текущим эффектом.
  // Следующая строка текста остаётся следующей.
  function repeatCurrent() {
    if (exporting) return;
    // Что показано сейчас — последнее событие, появившееся не позже текущего момента.
    // Если ещё ничего не поставлено (или видео отмотано до первого события), повторять нечего.
    const cur = activeEventAt(video.currentTime);
    if (!cur) return;
    events.push({
      time: video.currentTime,
      kind: cur.kind, // строка, титр или пустая строка (повтор пустоты: надпись остаётся скрытой)
      text: cur.text,
      artist: cur.artist,
      song: cur.song,
      lineIndex: cur.lineIndex,
      ix: ghost.ix,
      iy: ghost.iy,
      x: GRID[ghost.ix],
      y: GRID[ghost.iy],
      effect: ghost.effect,
      plate: plateOn,
      repeat: true,
    });
    refresh();
  }

  function undo() {
    if (exporting || !events.length) return;
    // Снимаем последнее записанное событие — повтор так же, как обычную строку.
    const last = events.pop();
    ghost.ix = last.ix;
    ghost.iy = last.iy;
    ghost.effect = last.effect;
    refresh();
  }

  function moveGhost(dx, dy) {
    if (exporting || ghostItem() === null) return;
    ghost.ix = clamp(ghost.ix + dx, 0, GRID.length - 1);
    ghost.iy = clamp(ghost.iy + dy, 0, GRID.length - 1);
    renderPreview();
  }

  function setEffect(n) {
    if (exporting) return;
    ghost.effect = n;
    refresh();
  }

  function togglePlate() {
    if (exporting) return;
    plateOn = !plateOn;
    refresh();
  }

  function replay() {
    if (exporting) return;
    ended = false;
    video.currentTime = 0;
    video.play().catch(function (e) {
      showError(mainError, "Не удалось запустить видео: " + e.message);
    });
    refresh();
  }

  // На части телефонов первый кадр появляется только после короткого запуска.
  // Звук на этот миг глушим, затем возвращаем как было.
  function showFirstFrame() {
    const wasMuted = video.muted;
    video.muted = true;
    const started = video.play();
    function settle() {
      video.pause();
      video.muted = wasMuted;
      try {
        video.currentTime = 0.001;
      } catch (e) {
        console.warn("Не удалось перейти к первому кадру", e);
      }
      renderPreview();
    }
    if (started && typeof started.then === "function") {
      started.then(settle).catch(function () {
        video.muted = wasMuted;
        try {
          video.currentTime = 0.001;
        } catch (e) {
          console.warn("Не удалось перейти к первому кадру", e);
        }
      });
    } else {
      settle();
    }
  }

  function tap(btn, action) {
    btn.addEventListener("click", function () {
      action();
      btn.blur();
    });
  }

  tap(playBtn, togglePlay);
  tap(nextBtn, showNextLine);
  tap(repeatBtn, repeatCurrent);
  tap(undoBtn, undo);
  tap(moveUpBtn, function () { moveGhost(0, -1); });
  tap(moveDownBtn, function () { moveGhost(0, 1); });
  tap(moveLeftBtn, function () { moveGhost(-1, 0); });
  tap(moveRightBtn, function () { moveGhost(1, 0); });
  tap(plateBtn, togglePlate);
  tap(replayBtn, replay);
  for (const btn of effectButtons) {
    tap(btn, function () {
      setEffect(Number(btn.getAttribute("data-effect")));
    });
  }
  canvas.addEventListener("click", function () {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  });

  document.addEventListener("keydown", function (e) {
    if (mainScreen.hidden) return;
    const tag = document.activeElement ? document.activeElement.tagName : "";
    if (tag === "TEXTAREA" || tag === "INPUT") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const k = e.key;
    if (k === " " || k === "Spacebar" || e.code === "Space") {
      e.preventDefault();
      if (e.repeat) return;
      if (e.shiftKey) repeatCurrent();
      else showNextLine();
    } else if (k === "ArrowUp") {
      e.preventDefault();
      moveGhost(0, -1);
    } else if (k === "ArrowDown") {
      e.preventDefault();
      moveGhost(0, 1);
    } else if (k === "ArrowLeft") {
      e.preventDefault();
      moveGhost(-1, 0);
    } else if (k === "ArrowRight") {
      e.preventDefault();
      moveGhost(1, 0);
    } else if (/^[0-9]$/.test(k)) {
      e.preventDefault();
      setEffect(Number(k));
    } else if (e.code === "KeyB" || k === "b" || k === "B" || k === "и" || k === "И") {
      e.preventDefault();
      if (!e.repeat) togglePlate();
    } else if (k === "p" || k === "P" || k === "з" || k === "З") {
      e.preventDefault();
      if (!e.repeat) togglePlay();
    } else if (k === "Backspace") {
      e.preventDefault();
      if (!e.repeat) undo();
    }
  });

  // ---------- сборка видео ----------
  function pickMimeType() {
    if (typeof MediaRecorder === "undefined") return null;
    // Сначала MP4 с H.264: его открывают почти все телефоны.
    // WebM оставляем запасным вариантом, VP8 обычно совместимее VP9.
    const candidates = [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/mp4;codecs=avc1.4D401E,mp4a.40.2",
      "video/mp4;codecs=avc1.64001E,mp4a.40.2",
      "video/mp4;codecs=avc1,mp4a.40.2",
      "video/mp4;codecs=avc1.42E01E,opus",
      "video/mp4;codecs=avc1,opus",
      "video/mp4;codecs=avc1.42E01E",
      "video/mp4;codecs=avc1",
      "video/webm;codecs=vp8,opus",
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8",
      "video/webm",
    ];
    for (const m of candidates) {
      if (MediaRecorder.isTypeSupported(m)) return m;
    }
    return "";
  }

  function extensionFor(type) {
    const t = String(type || "");
    if (t.includes("mp4")) return "mp4";
    if (t.includes("matroska")) return "mkv";
    return "webm";
  }

  function captureAudio(v) {
    try {
      if (typeof v.captureStream === "function") return v.captureStream();
      if (typeof v.mozCaptureStream === "function") return v.mozCaptureStream();
    } catch (e) {
      console.warn("Звук из видео получить не удалось", e);
    }
    return null;
  }

  async function exportVideo() {
    if (exporting) return;
    const mime = pickMimeType();
    if (mime === null || typeof canvas.captureStream !== "function") {
      showError(mainError, "Этот браузер не умеет записывать видео с холста (MediaRecorder).");
      return;
    }
    exporting = true;
    showError(mainError, "");
    exportStatus.textContent = "Собираю видео… 0%";
    updateButtons();

    const wasTime = video.currentTime;
    video.pause();

    const chunks = [];
    let recorder = null;
    let audioStream = null;
    let note = "";

    try {
      await fontLoading;
      video.currentTime = 0;
      await waitFor(video, "seeked", 5000);

      const fps = 30;
      exportCanvas.width = canvas.width;
      exportCanvas.height = canvas.height;
      frameMode = "drawImage";
      const out = exportCanvas.captureStream(fps);
      audioStream = captureAudio(video);
      let audioTracksAtStart = 0;
      if (audioStream) {
        const tracks = audioStream.getAudioTracks();
        tracks.forEach(function (t) {
          out.addTrack(t);
        });
        audioTracksAtStart = tracks.length;
        if (!tracks.length) note = " В исходном видео нет звуковой дорожки, или браузер её не отдал.";
      } else {
        note = " Браузер не отдал звук исходного видео, файл будет без звука.";
      }

      const options = mime ? { mimeType: mime, videoBitsPerSecond: 2500000 } : { videoBitsPerSecond: 2500000 };
      recorder = new MediaRecorder(out, options);
      // Голый video/mp4 в Chrome может дать VP9. Если браузер так сделал, а H.264 доступен,
      // пересобираем запись уже с явным avc1.
      if (recorder.mimeType && recorder.mimeType.includes("mp4") && !/avc1|avc3|h264/i.test(recorder.mimeType)) {
        const h264 = ["video/mp4;codecs=avc1,opus", "video/mp4;codecs=avc1"].find(function (m) {
          return MediaRecorder.isTypeSupported(m);
        });
        if (h264) recorder = new MediaRecorder(out, { mimeType: h264, videoBitsPerSecond: 2500000 });
      }
      recorder.ondataavailable = function (e) {
        if (e.data && e.data.size) chunks.push(e.data);
      };
      const stopped = new Promise(function (resolve, reject) {
        recorder.onstop = resolve;
        recorder.onerror = function (e) {
          reject(e.error || new Error("ошибка записи"));
        };
      });

      // Без timeslice: иначе Chrome часто не пишет длительность в WebM,
      // и телефонный плеер не открывает файл или не показывает полосу времени.
      recorder.start();
      await video.play();

      let blankFrames = 0;
      let paintedFrames = 0;
      await new Promise(function (resolve) {
        let painting = false;
        async function paintNow(t) {
          const ok = await paintVideoFrame(exportCtx, video, exportCanvas.width, exportCanvas.height);
          drawCaptions(exportCtx, exportCanvas.width, exportCanvas.height, t, false);
          paintedFrames++;
          if (!ok) blankFrames++;
        }
        function tick() {
          if (!exporting) return resolve();
          if (painting) {
            if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(tick);
            else requestAnimationFrame(tick);
            return;
          }
          painting = true;
          paintNow(video.currentTime).then(function () {
            painting = false;
            const d = video.duration || 1;
            exportStatus.textContent = "Собираю видео… " + Math.min(100, Math.round((video.currentTime / d) * 100)) + "%";
            if (video.ended) return resolve();
            if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(tick);
            else requestAnimationFrame(tick);
          }).catch(function (e) {
            painting = false;
            console.warn(e);
            if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(tick);
            else requestAnimationFrame(tick);
          });
        }
        video.addEventListener("ended", function onEnd() {
          video.removeEventListener("ended", onEnd);
          paintNow(video.duration || video.currentTime).then(resolve).catch(function () { resolve(); });
        });
        tick();
      });
      if (paintedFrames && blankFrames === paintedFrames) {
        note += " Кадры ролика в файл не попали: браузер отдал только звук.";
      }

      // Дать записи забрать последние кадры
      await new Promise(function (r) { setTimeout(r, 300); });
      recorder.stop();
      await stopped;

      const type = recorder.mimeType || mime || "video/webm";
      const blob = new Blob(chunks, { type: type });
      if (!blob.size) throw new Error("получился пустой файл");
      const ext = extensionFor(type);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "video-s-subtitrami." + ext;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);

      const hasAudio = audioTracksAtStart > 0;
      exportStatus.textContent =
        "Готово: " + ext.toUpperCase() + ", " + (blob.size / 1024 / 1024).toFixed(1) + " МБ" +
        (hasAudio ? ", со звуком." : ", без звука.") + note;

      window.__lastExport = { size: blob.size, type: type, hasAudio: !!hasAudio, url: url, frameMode: frameMode, blankFrames: blankFrames, paintedFrames: paintedFrames };
    } catch (e) {
      console.error(e);
      if (recorder && recorder.state !== "inactive") {
        try { recorder.stop(); } catch (e2) { console.warn(e2); }
      }
      showError(mainError, "Не получилось собрать видео: " + (e && e.message ? e.message : e));
      exportStatus.textContent = "";
    } finally {
      exporting = false;
      ended = true;
      try {
        video.currentTime = Math.min(wasTime, video.duration || wasTime);
      } catch (e) {
        console.warn(e);
      }
      refresh();
    }
  }

  function waitFor(target, name, timeout) {
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () {
        target.removeEventListener(name, onOk);
        reject(new Error("видео не перемоталось к началу"));
      }, timeout);
      function onOk() {
        clearTimeout(timer);
        target.removeEventListener(name, onOk);
        resolve();
      }
      if (name === "seeked" && target.currentTime === 0 && target.readyState >= 2) {
        clearTimeout(timer);
        resolve();
        return;
      }
      target.addEventListener(name, onOk);
    });
  }

  downloadBtn.addEventListener("click", function () {
    exportVideo();
    downloadBtn.blur();
  });

  // Для проверки
  window.__demo = {
    get events() { return events.map(function (e) { return Object.assign({}, e); }); },
    get ghost() { return Object.assign({ x: GRID[ghost.ix], y: GRID[ghost.iy] }, ghost); },
    get lines() { return lines.slice(); },
    get title() { return title ? Object.assign({}, title) : null; },
    get plate() { return plateOn; },
    get fontReady() { return fontReady; },
    get exporting() { return exporting; },
    get frameMode() { return frameMode; },
    grid: GRID.slice(),
    effects: EFFECTS,
  };

  readLines();
  requestAnimationFrame(loop);
})();
