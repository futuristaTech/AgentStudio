const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../../static/app.js'), 'utf8');
function functionSource(name, next) {
  return source.slice(source.indexOf(name), source.indexOf(next, source.indexOf(name) + name.length));
}

test('essential skill stays selected when disabled controls are omitted from FormData', async () => {
  const skills = [{name:'developpement', enabled:true}, {name:'hermes-agent', enabled:true, required:true}, {name:'other', enabled:true}];
  const agent = {id:'agent', connection_id:'connection', profile:'developpeur'};
  const editor = {elements:{model_choice:{selectedOptions:[{dataset:{keep:'true'}}]}}};
  const calls = [];
  let closed = false;
  const context = vm.createContext({
    newAgentContext:{form:editor, skills, created:agent},
    FormData:class {getAll(){return ['0'];}},
    api:async (path, method, body) => {
      calls.push({path, method, body});
      if (path==='/agents/agent/skills') return skills.map(s=>({...s}));
      assert.equal(body.identifier, 'other');
      assert.equal(body.enabled, false);
      skills[2].enabled = false;
      return {result:{ok:true}};
    },
    closeModal:()=>{closed=true;}, refresh:async()=>{}, toast:()=>{},
  });
  vm.runInContext(functionSource('async function createConfiguredAgent(', 'function newTask('), context);
  await context.createConfiguredAgent(editor, {});
  assert.equal(closed, true);
  assert.equal(calls.filter(c=>c.method==='POST').length, 1);
  assert.equal(skills[1].enabled, true);
});

test('editing a profile never disables its essential skill', async () => {
  const changes=[];
  const context=vm.createContext({
    agentEditor:{id:'agent', skills:[{name:'hermes-agent',enabled:true,required:true}]},
    FormData:class {getAll(){return [];}},
    api:async(...args)=>{changes.push(args);}, toast:()=>{},
  });
  vm.runInContext(functionSource('async function saveAgentSkills(', 'async function '), context);
  await context.saveAgentSkills({});
  assert.deepEqual(changes, []);
});
