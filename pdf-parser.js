
(function () {
  "use strict";

  const LETTERS = ["A", "B", "C", "D"];

  function normalize(text) {
    return String(text || "")
      .normalize("NFC")
      .replace(/\r\n?/g, "\n")
      .replace(/\u00a0/g, " ")
      .replace(/[\u200B\uFEFF]/g, "")
      .replace(/[\u2028\u2029]/g, "\n")
      .replace(/[ \t]+/g, " ")
      .split("\n")
      .map(line => line.trim())
      .join("\n")
      .trim();
  }

  function clean(text) {
    return String(text || "")
      .split("\n")
      .map(line => line.trim())
      .filter(Boolean)
      .join("\n")
      .trim();
  }

  function questionStart(line) {
    const match = line.match(
      /^(?:Q(?:uestion)?\s*\.?\s*)?(?:\((\d{1,4})\)|(\d{1,4})[.)])\s+(.+)$/i
    );

    if (!match) return null;

    return {
      number: Number(match[1] || match[2]),
      text: match[3].trim()
    };
  }

  function toLetter(value) {
    const roman = ["I", "II", "III", "IV"].indexOf(value.toUpperCase());
    return roman >= 0 ? LETTERS[roman] : /^[1-4]$/.test(value) ? LETTERS[Number(value)-1] : value.toUpperCase();
  }

  function optionStart(line) {
    const match = line.match(
      /^(?:\(((?:iv|iii|ii|i|[a-d1-4]))\)|((?:iv|iii|ii|i|[a-d]))[.)])\s*(.*)$/i
    );

    if (!match) return null;

    return {
      letter: toLetter(match[1] || match[2]),
      text: match[3].trim()
    };
  }

  function answerLine(line) {
    const match = line.match(
      /^(?:correct\s+answer|answer|ans\.?|விடை|பதில்|சரியான\s+விடை)\s*[:.\-]?\s*\(?((?:iv|iii|ii|i|[a-d1-4]))\)?\s*$/i
    );

    return match ? toLetter(match[1]) : "";
  }

  function isKeyHeading(line) {
    return /^(?:answer\s*keys?|answers|correct\s+answers|answer\s+sheet|விடைக்குறிப்பு|விடைகள்|விடை\s*குறிப்பு|பதில்கள்)\s*[:.\-]?\s*$/i.test(line);
  }

  function isPageNumber(line) {
    return /^page\s+\d+(?:\s+of\s+\d+)?$/i.test(line);
  }

  function parseAnswerKey(text) {
    const answers = {};
    const conflicts = new Set();

    const source = normalize(text);

    const pattern =
      /(?:^|[\s,;|])(?:Q\s*)?\(?(\d{1,4})\)?\s*[.):=\-–]?\s*\(?((?:iv|iii|ii|i|[a-d1-4]))\)?(?=$|[\s,;|.])/gi;

    let match;

    while ((match = pattern.exec(source)) !== null) {
      if (/^[1-4]$/.test(match[2]) && !/[\s.):=\-–(]/.test(match[0].trim().replace(/^Q\s*/i, "").replace(/^\(?\d+/, ""))) continue;
      const number = Number(match[1]);
      const letter = toLetter(match[2]);

      if (answers[number] && answers[number] !== letter) {
        conflicts.add(number);
      } else {
        answers[number] = letter;
      }
    }

    for (const number of conflicts) {
      delete answers[number];
    }

    return {
      answers,
      conflicts: [...conflicts]
    };
  }

  function splitInlineOptions(text) {
    return text.split("\n").map(line => {
      const markers = [
        ...line.matchAll(
          /(?:^|\s)(?:\(((?:iv|iii|ii|i|[a-d1-4]))\)|((?:iv|iii|ii|i|[a-d]))[.)])(?=\s|$)/gi
        )
      ];

      const letters = markers.map(
        m => toLetter(m[1] || m[2])
      );

      const ordered =
        letters.length >= 2 &&
        letters.every((letter, i) =>
          i === 0 ||
          LETTERS.indexOf(letter) ===
          LETTERS.indexOf(letters[i - 1]) + 1
        );

      if (!ordered) return line;

      return line.replace(
        /(?:^|\s)(?:\(((?:iv|iii|ii|i|[a-d1-4]))\)|((?:iv|iii|ii|i|[a-d]))[.)])(?=\s|$)/gi,
        (_, a, b) => "\n(" + (a || b) + ")"
      );
    }).join("\n");
  }

  function parse(text, externalKey = "") {
    const source = splitInlineOptions(normalize(text));

    const lines = source.split("\n");

    const questions = [];
    const warnings = [];

    let current = null;
    let keyMode = false;
    let embeddedKey = [];
    let activeOption = -1;

    function completeOptions(question) {
      return question &&
        question.options.every(
          option => option.trim().length > 0
        );
    }

    function finishQuestion() {
      if (!current) return;

      current.question = clean(current.question);

      current.options = current.options.map(clean);

      current.explanation = clean(current.explanation);

      if (!current.question ||
          !completeOptions(current)) {

        warnings.push(
          "Question " + current.sourceNumber +
          " has incomplete text or options."
        );
      }

      questions.push(current);

      current = null;
      activeOption = -1;
    }

    function beginQuestion(start) {
      current = {
        sourceNumber: start.number,
        question: start.text,
        options: ["", "", "", ""],
        answer: "",
        explanation: "",
        answerSource: "",
        conflict: false
      };

      activeOption = -1;
    }

    for (const rawLine of lines) {
      const line = rawLine.trim();

      if (!line || isPageNumber(line)) continue;

      if (isKeyHeading(line)) {
        finishQuestion();
        keyMode = true;
        continue;
      }

      if (keyMode) {
        embeddedKey.push(line);
        continue;
      }

      if (current && line.startsWith("KAT_TABLE:")) {
        try {
          const t=JSON.parse(decodeURIComponent(line.slice(10)));
          if(current.table_data) throw Error("Multiple tables require manual review");
          current.table_data=t;
        } catch(e) { warnings.push("Question "+current.sourceNumber+": "+e.message); current.question+="\n"+line; }
        continue;
      }
      const start = questionStart(line);
      const option = optionStart(line);
      const answer = answerLine(line);

      if (!current) {
        if (start) beginQuestion(start);
        continue;
      }

      // Only recognise a new numbered question
      // after the current question reaches option D.
      // This preserves numbered statements.

      if (start && activeOption === 3 &&
          completeOptions(current)) {

        finishQuestion();
        beginQuestion(start);
        continue;
      }

      if (answer) {
        if (current.answer &&
            current.answer !== answer) {

          current.conflict = true;

        } else {
          current.answer = answer;
          current.answerSource = "Inline answer";
        }

        continue;
      }

      if (option) {
        const index = LETTERS.indexOf(option.letter);

        // Accept option markers only in A-B-C-D order.

        if (index === activeOption + 1) {
          activeOption = index;
          current.options[index] = option.text;
          continue;
        }
      }

      if (/^(?:Explanation|விளக்கம்)\s*:/i.test(line)) {
        current.explanation +=
          "\n" + line.replace(/^[^:]+:\s*/, "");
        continue;
      }

      if (current.explanation) {
        current.explanation += "\n" + line;
      } else if (activeOption >= 0) {
        current.options[activeOption] += "\n" + line;
      } else {
        current.question += "\n" + line;
      }
    }

    finishQuestion();

    const embedded = parseAnswerKey(
      embeddedKey.join("\n")
    );

    const external = parseAnswerKey(externalKey);

    const numberCounts = {};

    for (const q of questions) {
      numberCounts[q.sourceNumber] =
        (numberCounts[q.sourceNumber] || 0) + 1;
    }

    for (const q of questions) {
      const number = q.sourceNumber;

      const candidates = [
        q.answer,
        embedded.answers[number],
        external.answers[number]
      ].filter(Boolean);

      const unique = [...new Set(candidates)];

      const duplicateNumber =
        numberCounts[number] > 1;

      const keyConflict =
        embedded.conflicts.includes(number) ||
        external.conflicts.includes(number);

      if (
        unique.length > 1 ||
        keyConflict ||
        q.conflict ||
        duplicateNumber
      ) {
        q.answer = "";
        q.conflict = true;
        q.answerSource = "Manual verification required";

        warnings.push(
          "Question " + number +
          ": conflicting answers or duplicate numbering."
        );

      } else if (unique.length === 1) {
        q.answer = unique[0];

        if (external.answers[number]) {
          q.answerSource = "Separate answer key";
        } else if (embedded.answers[number]) {
          q.answerSource = "Embedded answer key";
        }

      } else {
        q.answer = "";
        q.answerSource = "Manual selection required";
      }
    }

    return {
      questions,
      warnings,
      total: questions.length,
      answered: questions.filter(
        q => LETTERS.includes(q.answer)
      ).length,
      missingAnswers: questions.filter(
        q => !LETTERS.includes(q.answer)
      ).length
    };
  }

  function validate(question) {
    const errors = [];
    if(question.table_data!=null){
      const t=question.table_data;
      if(!t||typeof t!=="object"||!Array.isArray(t.rows)||typeof t.header!=="boolean"||!Array.isArray(t.merges)){
        errors.push("Invalid table structure: rows, header and merges are required.");
      }else{
        const n=t.rows[0]?.length;
        if(!n||n>8||!t.rows.length||t.rows.length>20||t.rows.some(r=>!Array.isArray(r)||r.length!==n||r.some(v=>typeof v!=="string"||v.length>1000)))errors.push("Table exceeds editor limits or has inconsistent columns.");
        if(t.merges.some(m=>!Array.isArray(m)||m.length!==4||!m.every(Number.isInteger)||m[0]<0||m[1]<0||m[2]<m[0]||m[3]<m[1]||m[2]>=t.rows.length||m[3]>=n))errors.push("Invalid merged cells.");
        const pgJson=v=>Array.isArray(v)?"["+v.map(pgJson).join(", ")+"]":v!==null&&typeof v==="object"?"{"+Object.entries(v).map(([k,x])=>JSON.stringify(k)+": "+pgJson(x)).join(", ")+"}":JSON.stringify(v);
        if(new TextEncoder().encode(pgJson(t)).length>16000)errors.push("Table exceeds the database limit of 16,000 bytes. Shorten or split the table.");
      }
    }

    if (!String(question.question || "").trim()) {
      errors.push("Question text is missing.");
    }

    if (
      !Array.isArray(question.options) ||
      question.options.length !== 4 ||
      question.options.some(
        option => !String(option || "").trim()
      )
    ) {
      errors.push("Four complete options are required.");
    }

    if (!LETTERS.includes(question.answer)) {
      errors.push("Select the correct answer.");
    }

    return {
      valid: errors.length === 0,
      errors
    };
  }

  function tableLine(rows,merges=[]) {
    const n=Math.max(...rows.map(r=>r.length));
    if(rows.length>20||n>8||rows.some(r=>r.some(v=>v.length>1000))) throw Error("Table exceeds existing editor limits (20 rows, 8 columns, 1000 characters per cell).");
    return "KAT_TABLE:"+encodeURIComponent(JSON.stringify({rows:rows.map(r=>Array.from({length:n},(_,i)=>r[i]||"")),header:true,merges}));
  }
  async function extractWord(file) {
    if (!window.JSZip) return extractWordLegacy(file);
    const zip=await window.JSZip.loadAsync(await file.arrayBuffer());
    const xml=await zip.file("word/document.xml").async("string");
    const doc=new DOMParser().parseFromString(xml,"application/xml");
    const ns="http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const body=doc.getElementsByTagNameNS(ns,"body")[0];
    if(!body) throw Error("Invalid Word document");
    const children=(el,name)=>Array.from(el.children).filter(c=>c.namespaceURI===ns&&c.localName===name);
    const txt=el=>Array.from(el.getElementsByTagNameNS(ns,"t"),t=>t.textContent).join("");
    const tables=Array.from(body.getElementsByTagNameNS(ns,"tbl"));
    if(!tables.length) return extractWordLegacy(file);
    if(body.getElementsByTagNameNS(ns,"numPr").length) return extractWordLegacy(file);
    const lines=[];
    function walk(el){
      if(el.namespaceURI===ns&&el.localName==="tbl"){
        const rows=[],merges=[];let active=new Map();
        if(el.getElementsByTagNameNS(ns,"tbl").length)throw Error("Nested Word tables require manual review.");
        children(el,"tr").forEach((r,i)=>{
          const row=[],next=new Map();let j=0;
          const prop=(node,name)=>children(node,name)[0];
          const val=node=>node?.getAttributeNS(ns,"val");
          const before=Number(val(prop(prop(r,"trPr")||r,"gridBefore"))||0);
          if(before)throw Error("Offset Word table rows require manual review.");
          for(const c of children(r,"tc")){
            const p=prop(c,"tcPr")||c,span=Number(val(prop(p,"gridSpan"))||1),vm=prop(p,"vMerge");
            if(!Number.isInteger(span)||span<1||j+span>8)throw Error("Invalid Word table column span.");
            const value=children(c,"p").map(txt).join("\n");
            if(vm&&val(vm)!=="restart"){
              const m=active.get(j);
              if(!m||m[3]!==j+span-1||value.trim())throw Error("Inconsistent vertical Word merge; review manually.");
              m[2]=i;next.set(j,m);
              for(let k=0;k<span;k++)row.push("");
            }else{
              row.push(value);for(let k=1;k<span;k++)row.push("");
              if(span>1||vm){const m=[i,j,i,j+span-1];merges.push(m);if(vm)next.set(j,m);}
            }
            j+=span;
          }
          rows.push(row);active=next;
        });
        lines.push(tableLine(rows,merges.filter(m=>m[0]!==m[2]||m[1]!==m[3])));
      }else if(el.namespaceURI===ns&&el.localName==="p") lines.push(txt(el));
      else Array.from(el.children).forEach(walk);
    }
    walk(body);
    return lines.join("\n");
  }
  async function extractWordLegacy(file) {
    const result=await window.mammoth.convertToHtml({arrayBuffer:await file.arrayBuffer()});
    const doc=new DOMParser().parseFromString(result.value,"text/html");
    const lines=[];
    for(const el of doc.body.children){
      if(el.tagName==="TABLE"){
        const rows=Array.from(el.rows,()=>[]),merges=[];
        Array.from(el.rows).forEach((r,i)=>{let j=0;for(const c of r.cells){
          while(rows[i][j]!==undefined)j++;
          const h=c.rowSpan,w=c.colSpan;
          if(h<1||w<1||i+h>rows.length||j+w>8)throw Error("Invalid merged Word table.");
          for(let y=i;y<i+h;y++)for(let x=j;x<j+w;x++){
            if(rows[y][x]!==undefined)throw Error("Overlapping Word table cells.");
            rows[y][x]="";
          }
          rows[i][j]=Array.from(c.querySelectorAll("p"),p=>p.textContent).join("\n")||c.textContent;
          if(h>1||w>1)merges.push([i,j,i+h-1,j+w-1]);j+=w;
        }});
        lines.push(tableLine(rows.map(r=>Array.from(r,v=>v??"")),merges));
      }else if(el.matches("ol,ul")){
        Array.from(el.children).forEach((li,i)=>lines.push((Number(el.getAttribute("start")||1)+i)+". "+li.textContent));
      }else lines.push(el.textContent);
    }
    return lines.join("\n");
  }
  // Conservative detection of fully ruled rectangular PDF grids.
  async function pdfGridLines(page,items) {
    const O=window.pdfjsLib.OPS,ops=await page.getOperatorList();
    const H=[],V=[],stack=[];let m=[1,0,0,1,0,0];
    const point=(x,y)=>[m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]];
    function edge(a,b){
      if(Math.abs(a[1]-b[1])<0.8&&Math.abs(a[0]-b[0])>8)H.push([a[1],Math.min(a[0],b[0]),Math.max(a[0],b[0])]);
      if(Math.abs(a[0]-b[0])<0.8&&Math.abs(a[1]-b[1])>8)V.push([a[0],Math.min(a[1],b[1]),Math.max(a[1],b[1])]);
    }
    for(let i=0;i<ops.fnArray.length;i++){
      const f=ops.fnArray[i],a=ops.argsArray[i];
      if(f===O.save)stack.push(m.slice());
      else if(f===O.restore)m=stack.pop()||[1,0,0,1,0,0];
      else if(f===O.transform){const [x,y,z,w,u,v]=a;const [A,B,C,D,E,F]=m;m=[A*x+C*y,B*x+D*y,A*z+C*w,B*z+D*w,A*u+C*v+E,B*u+D*v+F];}
      else if(f===O.constructPath){
        let k=0,p=null,start=null;
        for(const cmd of a[0]){
          const d=a[1];
          if(cmd===O.moveTo){p=point(d[k++],d[k++]);start=p;}
          else if(cmd===O.lineTo){const q=point(d[k++],d[k++]);if(p)edge(p,q);p=q;}
          else if(cmd===O.rectangle){const x=d[k++],y=d[k++],w=d[k++],h=d[k++];const q=[point(x,y),point(x+w,y),point(x+w,y+h),point(x,y+h)];if(Math.min(Math.abs(w),Math.abs(h))<2){if(Math.abs(w)>Math.abs(h))edge(q[0],q[1]);else edge(q[0],q[3]);}else q.forEach((v,j)=>edge(v,q[(j+1)%4]));}
          else if(cmd===O.closePath){if(p&&start)edge(p,start);p=start;}
          else if(cmd===O.curveTo){k+=6;p=null;}
          else if(cmd===O.curveTo2||cmd===O.curveTo3){k+=4;p=null;}
          else break;
        }
      }
    }
    const unique=a=>a.sort((x,y)=>x-y).filter((x,i,b)=>!i||x-b[i-1]>1.5);
    const covers=(lines,c,a,b)=>{
      let end=a;for(const l of lines.filter(l=>Math.abs(l[0]-c)<1.5).sort((x,y)=>x[1]-y[1])){if(l[1]<=end+2&&l[2]>end)end=l[2];}return end>=b-2;
    };
    const grids=[];
    for(const h of H){
      const [top,left,right]=h;
      const xs=unique(V.filter(v=>v[0]>=left-1.5&&v[0]<=right+1.5&&v[1]<top-8&&v[2]>=top-2).map(v=>v[0]));
      if(xs.length<3||xs.length>9||Math.abs(xs[0]-left)>2||Math.abs(xs.at(-1)-right)>2)continue;
      const ys=unique(H.filter(l=>l[0]<=top+1&&covers(H,l[0],left,right)).map(l=>l[0])).reverse();
      let bottom=top;const bounds=[top];
      for(const y of ys){if(y>=top-2)continue;if(!xs.every(x=>covers(V,x,y,top)))break;bounds.push(y);bottom=y;}
      if(bounds.length<3||bounds.length>21)continue;
      if(grids.some(g=>left<g.right-2&&right>g.left+2&&bottom<g.top-2&&top>g.bottom+2))continue;
      const inside=items.filter(t=>t.transform[4]>=left-1&&t.transform[4]<right&&t.transform[5]<top&&t.transform[5]>=bottom);
      const rows=bounds.slice(0,-1).map((y,i)=>xs.slice(0,-1).map((x,j)=>inside.filter(t=>t.transform[4]>=x-1&&t.transform[4]<xs[j+1]-1&&t.transform[5]<y&&t.transform[5]>=bounds[i+1]).sort((a,b)=>Math.abs(a.transform[5]-b.transform[5])>3?b.transform[5]-a.transform[5]:a.transform[4]-b.transform[4]).map(t=>t.str).join(" ").trim()));
      if(rows.some(r=>r.filter(Boolean).length<2))continue;
      try{grids.push({left,right,top,bottom,inside,line:tableLine(rows)});}catch(e){continue;}
    }
    return grids;
  }

  async function extractPDF(file, onProgress) {
    if (!file) {
      throw new Error("Select a PDF file.");
    }

    if (!window.pdfjsLib) {
      throw new Error("PDF.js library is unavailable.");
    }

    if (file.size > 30 * 1024 * 1024) {
      throw new Error("PDF must be below 30 MB.");
    }

    const pdf = await window.pdfjsLib.getDocument({
      data: await file.arrayBuffer(),
      isEvalSupported: false
    }).promise;

    const pages = [];

    try {
      for (let pageNo = 1;
           pageNo <= pdf.numPages;
           pageNo++) {

        if (onProgress) {
          onProgress(pageNo, pdf.numPages);
        }

        const page = await pdf.getPage(pageNo);
        const content = await page.getTextContent();

        const rows = [];
        const items=content.items.filter(t=>typeof t.str==='string');
        let grids=[];try{grids=await pdfGridLines(page,items);}catch(e){console.warn('PDF grid detection skipped',e);}
        const used=new Set(grids.flatMap(g=>g.inside));
        const emitted=new Set();

        let line = [];
        let previousY = null;

        for (const item of content.items) {
          if (typeof item.str !== "string") continue;

          if(used.has(item)){const g=grids.find(g=>g.inside.includes(item));if(!emitted.has(g)){if(line.length)rows.push(line.join(" "));line=[];previousY=null;rows.push(g.line);emitted.add(g);}continue;}
          const y = item.transform?.[5] ?? 0;

          if (
            previousY !== null &&
            Math.abs(previousY - y) > 3 &&
            line.length
          ) {
            rows.push(line.join(" "));
            line = [];
          }

          line.push(item.str);
          previousY = y;

          if (item.hasEOL) {
            rows.push(line.join(" "));
            line = [];
            previousY = null;
          }
        }

        if (line.length) {
          rows.push(line.join(" "));
        }

        pages.push(rows.join("\n"));
      }

    } finally {
      await pdf.destroy();
    }

    const result = normalize(pages.join("\n\n"));

    if (!result) {
      throw new Error(
        "No selectable text found. " +
        "This PDF may require OCR."
      );
    }

    return result;
  }

  window.AdvancedPDFParser = Object.freeze({
    normalize,
    extractWord,
    parse,
    parseAnswerKey,
    validate,
    extractPDF
  });

})();
