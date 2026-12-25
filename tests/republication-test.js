// Frontend checks with a synthetic client. Database and student flows require
// separate integration tests against an isolated V3 backend.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(__dirname + '/../admin.html', 'utf8');
const match = html.match(/async function togglePublish\(id\)\{[\s\S]*?\n\}\n\nasync function deleteExam/);
assert(match, 'togglePublish function not found');
const source = match[0].replace(/\n\nasync function deleteExam$/, '');

async function scenario(exam, questionCount = 1) {
  const updates = [], notices = [], prompts = [];
  const ctx = {
    exams: [exam], school: {id:'school'}, Date,
    confirm: msg => { prompts.push(msg); return true; },
    check: e => { if (e) throw e; },
    refreshAll: async () => {},
    notify: (msg, error) => notices.push({msg, error}),
    db: { from(table) {
      if (table === 'questions') return {select() {return {eq() {return {eq: async () => ({count: questionCount, error: null})}}}}};
      if (table === 'tests') return {update(payload) {updates.push(payload); return {eq() {return {eq: async () => ({error:null})}}}}};
      throw Error('Unexpected table');
    }}
  };
  vm.createContext(ctx);
  await vm.runInContext(source + '\ntogglePublish("exam")', ctx);
  return {updates, notices, prompts};
}
(async () => {
  const base = {id:'exam', access_type:'private', minutes:30, start_at:null};
  let r = await scenario({...base, published:false, permanently_closed:true});
  assert.equal(r.updates.length, 1);
  assert.equal(r.updates[0].published, true);
  r = await scenario({...base, published:true});
  assert.equal(r.updates[0].published, false);
  assert.match(r.prompts[0], /Existing attempts will be retained/);
  r = await scenario({...base, published:false}, 0);
  assert.equal(r.updates.length, 0);
  assert.match(r.notices[0].msg, /Add questions/);
  r = await scenario({...base, published:false, permanently_closed:true, start_at:'2000-01-01T00:00:00Z'});
  assert.equal(r.updates.length, 0);
  assert.match(r.notices[0].msg, /already ended/);
  console.log('Frontend publication scenarios passed.');
})().catch(e => { console.error(e); process.exitCode = 1; });
