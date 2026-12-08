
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
    return /^(?:page\s*[:.-]?\s*\d+(?:\s*(?:of|\/)\s*\d+)?|[-–—]\s*\d+\s*[-–—]|\d+\s*\/\s*\d+|பக்கம்\s*\d+)$/i.test(line);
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

    let preamble=false;
    for (let li=0;li<lines.length;li++) {
      const line = lines[li].trim();
      if(!current&&!keyMode&&/^(?:general\s+instructions|instructions(?:\s+to\s+candidates)?|directions|வழிமுறைகள்|அறிவுறுத்தல்கள்)\s*[:.]?$/i.test(line)){preamble=true;continue;}
      if(preamble&&!current){
        const candidate=questionStart(line);
        if(!candidate)continue;
        let seen=-1;
        for(let j=li+1;j<Math.min(lines.length,li+100);j++){
          const op=optionStart(lines[j]);
          if(op&&LETTERS.indexOf(op.letter)===seen+1)seen++;
          if(seen===3)break;
          if(questionStart(lines[j])&&seen<0)break;
        }
        if(seen!==3)continue;
        preamble=false;
      }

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

  function tableLine(rows) {
    const n=Math.max(...rows.map(r=>r.length));
    if(rows.length>20||n>8||rows.some(r=>r.some(v=>v.length>1000))) throw Error("Table exceeds existing editor limits (20 rows, 8 columns, 1000 characters per cell).");
    return "KAT_TABLE:"+encodeURIComponent(JSON.stringify({rows:rows.map(r=>Array.from({length:n},(_,i)=>r[i]||"")),header:true,merges:[]}));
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
        if(el.getElementsByTagNameNS(ns,"gridSpan").length||el.getElementsByTagNameNS(ns,"vMerge").length) throw Error("Merged Word cells require manual review.");
        lines.push(tableLine(children(el,"tr").map(r=>children(r,"tc").map(c=>children(c,"p").map(txt).join("\n")))));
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
        const rows=Array.from(el.rows,r=>Array.from(r.cells,c=>Array.from(c.querySelectorAll("p"),p=>p.textContent).join("\n")||c.textContent));
        if(Array.from(el.querySelectorAll("td,th")).some(c=>c.colSpan>1||c.rowSpan>1)) throw Error("Merged Word cells require manual table entry in this version.");
        lines.push(tableLine(rows));
      }else if(el.matches("ol,ul")){
        Array.from(el.children).forEach((li,i)=>lines.push((Number(el.getAttribute("start")||1)+i)+". "+li.textContent));
      }else lines.push(el.textContent);
    }
    return lines.join("\n");
  }

  // Detect fully ruled rectangular grids; ambiguous or incomplete grids stay as text.
  async function pdfGrids(page,items){
    const O=window.pdfjsLib.OPS, list=await page.getOperatorList();
    let m=[1,0,0,1,0,0], stack=[], segments=[];
    const pt=(x,y)=>[m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]];
    const add=(a,b)=>{if(a&&b&&Math.hypot(a[0]-b[0],a[1]-b[1])>5)segments.push([a,b]);};
    for(let i=0;i<list.fnArray.length;i++){
      const f=list.fnArray[i],a=list.argsArray[i];
      if(f===O.save)stack.push(m.slice());
      else if(f===O.restore)m=stack.pop()||m;
      else if(f===O.transform){const [x,y,z,w,u,v]=a,[A,B,C,D,E,F]=m;m=[A*x+C*y,B*x+D*y,A*z+C*w,B*z+D*w,A*u+C*v+E,B*u+D*v+F];}
      else if(f===O.constructPath){
        let p=0,last=null,first=null;
        for(const op of a[0]){
          const v=a[1];
          if(op===O.moveTo){last=first=pt(v[p++],v[p++]);}
          else if(op===O.lineTo){const next=pt(v[p++],v[p++]);add(last,next);last=next;}
          else if(op===O.rectangle){const x=v[p++],y=v[p++],w=v[p++],h=v[p++];const q=[pt(x,y),pt(x+w,y),pt(x+w,y+h),pt(x,y+h)];q.forEach((v,j)=>add(v,q[(j+1)%4]));last=first=q[0];}
          else if(op===O.closePath){add(last,first);last=first;}
          else if(op===O.curveTo){p+=6;last=null;}
          else if(op===O.curveTo2||op===O.curveTo3){p+=4;last=null;}
        }
      }
    }
    const H=[],V=[];
    for(const [a,b] of segments){
      if(Math.abs(a[1]-b[1])<1.5&&Math.abs(a[0]-b[0])>12)H.push({k:(a[1]+b[1])/2,l:Math.min(a[0],b[0]),r:Math.max(a[0],b[0])});
      if(Math.abs(a[0]-b[0])<1.5&&Math.abs(a[1]-b[1])>5)V.push({k:(a[0]+b[0])/2,l:Math.min(a[1],b[1]),r:Math.max(a[1],b[1])});
    }
    const unique=values=>values.sort((a,b)=>a-b).filter((v,i,a)=>!i||v-a[i-1]>2);
    const covers=(lines,k,l,r)=>{let end=l;for(const s of lines.filter(s=>Math.abs(s.k-k)<2).sort((a,b)=>a.l-b.l)){if(s.l<=end+2&&s.r>end)end=s.r;}return end>=r-2;};
    // Join touching cell border segments on the same horizontal axis.
    const mergedH=[];
    for(const k of unique(H.map(h=>h.k))){
      const spans=H.filter(h=>Math.abs(h.k-k)<2).sort((a,b)=>a.l-b.l);
      let run=null;
      for(const h of spans){
        if(run&&h.l<=run.r+2)run.r=Math.max(run.r,h.r);
        else {run={k,l:h.l,r:h.r};mergedH.push(run);}
      }
    }
    const grids=[];
    for(const h of mergedH.sort((a,b)=>(b.r-b.l)-(a.r-a.l))){
      const xs=unique(V.filter(v=>v.k>=h.l-2&&v.k<=h.r+2&&v.l<=h.k+2&&v.r>=h.k-2).map(v=>v.k));
      if(xs.length<3||xs.length>9)continue;
      const left=xs[0],right=xs[xs.length-1];
      const ys=unique(H.filter(v=>covers(H,v.k,left,right)).map(v=>v.k)).filter(y=>xs.every(x=>covers(V,x,Math.min(y,h.k),Math.max(y,h.k))));
      if(ys.length<3||ys.length>21)continue;
      const bottom=ys[0],top=ys[ys.length-1];
      if(grids.some(g=>Math.abs(g.left-left)<2&&Math.abs(g.right-right)<2&&Math.abs(g.top-top)<2))continue;
      const cells=Array.from({length:ys.length-1},()=>Array.from({length:xs.length-1},()=>[])), used=new Set();
      for(const item of items){
        if(!item.str?.trim())continue;
        const x=item.transform[4]+Math.min(2,(item.width||0)/2),y=item.transform[5]+Math.min(2,(item.height||0)/2);
        const c=xs.findIndex((v,i)=>i<xs.length-1&&x>=v-1&&x<xs[i+1]-1);
        const ri=ys.findIndex((v,i)=>i<ys.length-1&&y>=v-1&&y<ys[i+1]-1);
        if(c<0||ri<0)continue;
        if(item.transform[4]+(item.width||0)>xs[c+1]+3)continue;
        cells[ys.length-2-ri][c].push(item);used.add(item);
      }
      const rows=cells.map(row=>row.map(cell=>cell.sort((a,b)=>Math.abs(a.transform[5]-b.transform[5])>3?b.transform[5]-a.transform[5]:a.transform[4]-b.transform[4]).map(x=>x.str.trim()).join(" ")));
      if(rows.filter(row=>row.filter(Boolean).length>=2).length<2)continue;
      if(items.some(item=>item.str?.trim()&&item.transform[4]>=left-1&&item.transform[4]<right-1&&item.transform[5]>=bottom-1&&item.transform[5]<top-1&&!used.has(item)))continue;
      // Recover immediately adjacent numbered rows only when text aligns to every column.
      let lower=bottom;
      const heights=ys.slice(1).map((y,i)=>y-ys[i]).sort((a,b)=>a-b);
      const maxGap=Math.min(65,Math.max(18,heights[Math.floor(heights.length/2)]*1.8));
      while(rows.length<20){
        const prev=rows[rows.length-1][0].trim().match(/^(\d+)[.)]?$/);
        if(!prev)break;
        const candidates=items.filter(t=>!used.has(t)&&t.str?.trim()&&t.transform[5]<lower+1&&t.transform[5]>=lower-maxGap&&t.transform[4]>=left-2&&t.transform[4]<right);
        if(!candidates.length)break;
        const y=Math.max(...candidates.map(t=>t.transform[5]));
        const line=candidates.filter(t=>Math.abs(t.transform[5]-y)<3);
        const cells=Array.from({length:xs.length-1},()=>[]);
        let valid=true;
        for(const t of line){
          const x=t.transform[4]+1;
          const c=xs.findIndex((v,i)=>i<xs.length-1&&x>=v-2&&x<xs[i+1]-1);
          if(c<0||t.transform[4]+(t.width||0)>xs[c+1]+3){valid=false;break;}
          cells[c].push(t);
        }
        const row=cells.map(c=>c.sort((a,b)=>a.transform[4]-b.transform[4]).map(t=>t.str.trim()).join(" "));
        const next=row[0].match(/^(\d+)[.)]?$/);
        if(!valid||!next||Number(next[1])!==Number(prev[1])+1||row.some(v=>!v))break;
        rows.push(row);line.forEach(t=>used.add(t));lower=y-3;
      }
      try{const marker=tableLine(rows);grids.push({left,right,bottom:lower,top,used,marker});}catch{}
    }
    // Fallback for serial-number tables: infer columns from repeated row alignment.
    const usable=items.filter(t=>t.str?.trim()&&!grids.some(g=>g.used.has(t)));
    const lines=[];
    for(const t of usable.sort((a,b)=>b.transform[5]-a.transform[5])){
      let l=lines.find(l=>Math.abs(l.y-t.transform[5])<3);
      if(!l){l={y:t.transform[5],items:[]};lines.push(l);}
      l.items.push(t);
    }
    for(const l of lines){
      const ordered=l.items.slice().sort((a,b)=>a.transform[4]-b.transform[4]);
      for(const head of ordered){
        if(!/^Sl\.?\s*(?:No\.?)?$/i.test(head.str.trim()))continue;
        const left=head.transform[4], right=left+page.view[2]*0.43;
        const heads=ordered.filter(t=>t.transform[4]>=left-1&&t.transform[4]<right);
        const starts=[left];
        for(const t of heads.slice(1)){
          const x=t.transform[4];if(x-starts[starts.length-1]>18)starts.push(x);
        }
        if(starts.length<3||starts.length>5)continue;
        const local=usable.filter(t=>t.transform[4]>=left-5&&t.transform[4]<right&&t.transform[5]<=l.y+2&&t.transform[5]>l.y-250);
        const nums=local.filter(t=>Math.abs(t.transform[4]-left)<18&&/^\d+\.?$/.test(t.str.trim())).sort((a,b)=>b.transform[5]-a.transform[5]);
        const seq=[];
        for(const t of nums){if(parseInt(t.str,10)===seq.length+1)seq.push(t);else if(seq.length)break;}
        if(seq.length<2)continue;
        const bounds=[l.y+3,...seq.map(t=>t.transform[5]+4)];
        const rows=[],used=new Set();
        for(let i=0;i<bounds.length;i++){
          const low=i+1<bounds.length?bounds[i+1]:seq[seq.length-1].transform[5]-4;
          const cells=starts.map(()=>[]);
          for(const t of local){
            const x=t.transform[4],y=t.transform[5];if(y>=bounds[i]||y<low)continue;
            let c=starts.length-1;while(c>0&&x<starts[c]-4)c--;
            cells[c].push(t);
          }
          rows.push(cells.map(c=>c.sort((a,b)=>Math.abs(a.transform[5]-b.transform[5])>3?b.transform[5]-a.transform[5]:a.transform[4]-b.transform[4]).map(t=>t.str.trim()).join(" ")));
          cells.flat().forEach(t=>used.add(t));
        }
        if(rows.some(row=>row.some(v=>!v))||rows.slice(1).some((row,i)=>parseInt(row[0],10)!==i+1))continue;
        if(grids.some(g=>[...used].some(t=>g.used.has(t))))continue;
        try{grids.push({left,right,top:l.y+3,bottom:seq[seq.length-1].transform[5]-4,used,marker:tableLine(rows)});}catch{}
      }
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
        const height=page.view[3]-page.view[1];
        const plain=content.items.filter(t=>typeof t.str==="string").map(t=>t.str.trim()).join(" ");
        if(pageNo===1&&/\bINSTRUCTIONS\b/i.test(plain)&&/TEST BOOKLET/i.test(plain)&&!/\([aA]\)\s/.test(plain))continue;
        content.items=content.items.filter(t=>!t.transform||((Math.abs(t.transform[1])<0.5&&Math.abs(t.transform[2])<0.5)&&!(/^\d{1,4}$/.test(t.str?.trim()||"")&&(t.transform[5]<height*0.065||t.transform[5]>height*0.96))));

        const rows = [];
        const grids=await pdfGrids(page,content.items).catch(()=>[]);
        const emitted=new Set();

        let line = [];
        let previousY = null;

        for (const item of content.items) {
          if (typeof item.str !== "string") continue;

          const grid=grids.find(g=>g.used.has(item));
          if(grid){if(!emitted.has(grid)){if(line.length)rows.push(line.join(" "));line=[];previousY=null;rows.push(grid.marker);emitted.add(grid);}continue;}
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

        // Strip isolated numeric page labels only at page edges, not numbered question statements.
        if(/^\d{1,4}$/.test(rows[0]?.trim()||""))rows.shift();
        if(/^\d{1,4}$/.test(rows[rows.length-1]?.trim()||""))rows.pop();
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
