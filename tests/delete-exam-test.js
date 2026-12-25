const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(__dirname + '/../admin.html', 'utf8');
const match = html.match(/async function deleteExam\(id\)\{[\s\S]*?\n\}\n\nfunction manageQuestions/);
assert(match);
const source = match[0].replace(/\n\nfunction manageQuestions$/, '');
async function run(exam, confirmed, phrase, returned) {
  const filters=[], notices=[]; let deletes=0;
  const ctx={exams: exam ? [exam] : [], school:{id:'my-school'}, confirm:()=>confirmed,
    prompt:()=>phrase, check:e=>{if(e)throw e;}, refreshAll:async()=>{},
    notify:(message,error)=>notices.push({message,error}),
    db:{from:table=>{assert.equal(table,'tests');return {delete(){deletes++;const q={eq(k,v){filters.push([k,v]);return q},select(){return q},async maybeSingle(){return {data:returned,error:null}}};return q}}}}
  };
  vm.createContext(ctx); await vm.runInContext(source+'\ndeleteExam("exam")',ctx);
  return {deletes,filters,notices};
}
(async()=>{
  const e={id:'exam',title:'Sample',published:false};
  let r=await run({...e,published:true},true,'DELETE',{id:'exam'}); assert.equal(r.deletes,0); assert.match(r.notices[0].message,/Unpublish/);
  r=await run(e,false,'DELETE',{id:'exam'});assert.equal(r.deletes,0);
  r=await run(e,true,'wrong',{id:'exam'});assert.equal(r.deletes,0);
  r=await run(e,true,'DELETE',{id:'exam'});assert.equal(r.deletes,1);assert.deepEqual(r.filters,[['id','exam'],['school_id','my-school']]);assert.match(r.notices[0].message,/deleted/);
  r=await run(e,true,'DELETE',null);assert.match(r.notices[0].message,/not deleted/);
  console.log('Deletion frontend checks passed.');
})().catch(e=>{console.error(e);process.exitCode=1});
