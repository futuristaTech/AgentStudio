from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

class Model(BaseModel):
    model_config = ConfigDict(extra='forbid')

class Login(Model):
    username: str = ''
    password: str

class Connection(Model):
    name: str = Field(min_length=1, max_length=100)
    agent_url: str
    dashboard_url: str = ''
    agent_secret_env: str = 'HERMES_API_KEY'
    dashboard_secret_env: str = 'HERMES_DASHBOARD_TOKEN'

class Agent(Model):
    connection_id: str
    profile: str = Field(pattern=r'^[a-z0-9][a-z0-9_-]{0,63}$')
    name: str = Field(min_length=1, max_length=100)
    description: str = ''
    model: str = ''
    provider: str | None = None
    instructions: str = ''
    create_remote: bool = False
    source_profile: str | None = Field(default=None,pattern=r'^[a-z0-9][a-z0-9_-]{0,63}$')

    @field_validator('profile', 'source_profile', mode='before')
    @classmethod
    def canonical_profile(cls, value):
        # Hermes creates lowercase IDs, but its scoped dashboard routes validate
        # the name as given. Normalize before duplicate checks and remote writes.
        return value.strip().lower() if isinstance(value, str) else value

class Project(Model):
    name: str = Field(min_length=1, max_length=100)
    description: str = ''
    path: str
    git_url: str | None = None
    instructions: str = ''

class Task(Model):
    name: str = Field(min_length=1, max_length=200)
    instructions: str = Field(min_length=1, max_length=50000)
    agent_id: str

class Position(Model):
    x: float
    y: float

# Steps whose outgoing links are selected by a branch.
BRANCHES = {'condition':('true','false'),'approval':('approved','rejected')}

class Step(Model):
    id: str = Field(pattern=r'^[a-zA-Z0-9_-]{1,80}$')
    name: str = Field(min_length=1)
    kind: Literal['trigger', 'agent', 'condition', 'approval', 'aggregate', 'output'] = 'agent'
    agent_id: str | None = None
    instructions: str = Field(default='', max_length=50000)
    inputs: str = ''
    outputs: str = ''
    dependencies: list[str] = Field(default_factory=list)
    target: str = '*'
    human_validation: bool = False
    max_attempts: int = Field(default=1, ge=1, le=5)
    timeout_seconds: int = Field(default=3600, ge=30, le=86400)
    # Dependency id -> branch of that dependency which activates this step.
    branches: dict[str, str] = Field(default_factory=dict)
    condition_mode: Literal['contains', 'not_contains'] = 'contains'
    condition_value: str = Field(default='', max_length=2000)
    message: str = Field(default='', max_length=5000)
    # Who answers a question asked by this step's agent: a person in the UI, or another agent.
    question_mode: Literal['human', 'agent'] = 'human'
    question_agent_id: str | None = None
    # Editor layout only; the scheduler never reads it.
    position: Position | None = None

    @model_validator(mode='after')
    def required_by_kind(self):
        if self.kind=='agent' and not self.agent_id:
            raise ValueError(f'L’étape {self.id} n’a pas d’agent affecté.')
        if self.kind=='agent' and not self.instructions.strip():
            raise ValueError(f'L’étape {self.id} n’a pas d’instructions.')
        if self.kind=='condition' and not self.condition_value:
            raise ValueError(f'La condition {self.id} n’a pas de valeur à rechercher.')
        if self.kind!='agent' and self.agent_id:
            raise ValueError(f'L’étape {self.id} ne peut pas avoir d’agent.')
        if self.question_mode=='agent':
            if self.kind!='agent':
                raise ValueError(f'L’étape {self.id} n’a pas d’agent : ses questions ne peuvent pas être routées.')
            if not self.question_agent_id:
                raise ValueError(f'L’étape {self.id} : choisir l’agent qui répond aux questions.')
            if self.question_agent_id==self.agent_id:
                raise ValueError(f'L’étape {self.id} : un agent ne peut pas répondre à ses propres questions.')
        else:
            self.question_agent_id=None
        return self

class Workflow(Model):
    name: str = Field(min_length=1, max_length=100)
    description: str = ''
    steps: list[Step] = Field(min_length=1, max_length=100)

class Launch(Model):
    project_ids: list[str] = Field(min_length=1, max_length=20)
    parameters: dict[str, str] = Field(default_factory=dict)

class Control(Model):
    action: Literal['stop', 'steer', 'approval']
    input: str = ''
    choice: Literal['once', 'deny'] = 'once'
    request_id: str | None = None

class ControlDecision(Model):
    answer: str = Field(default='',max_length=20000)

class SkillAction(Model):
    agent_id: str
    action: Literal['preview', 'install', 'toggle', 'uninstall', 'content']
    identifier: str
    enabled: bool = True

class CustomSkill(Model):
    agent_id: str
    name: str = Field(min_length=1,max_length=64,pattern=r'^[a-z0-9][a-z0-9._-]*$')
    description: str = Field(min_length=1,max_length=60)
    instructions: str = Field(min_length=1,max_length=100000)
    category: str | None = Field(default=None,min_length=1,max_length=64,pattern=r'^[a-z0-9][a-z0-9._-]*$')

    @field_validator('name','description','category',mode='before')
    @classmethod
    def trim_metadata(cls,value):
        return value.strip() if isinstance(value,str) else value

    @field_validator('description','instructions')
    @classmethod
    def non_blank(cls,value):
        if not value.strip():
            raise ValueError('La description et les instructions ne peuvent pas être vides.')
        return value

def validate_graph(workflow: Workflow):
    ids = [s.id for s in workflow.steps]
    if len(ids) != len(set(ids)):
        raise ValueError('Identifiants d’étapes dupliqués.')
    kinds = {s.id: s.kind for s in workflow.steps}
    if sum(k=='trigger' for k in kinds.values())>1:
        raise ValueError('Un workflow ne peut avoir qu’un seul déclencheur.')
    for s in workflow.steps:
        if len(s.dependencies)!=len(set(s.dependencies)):
            raise ValueError(f'Dépendance en double sur l’étape {s.id}.')
        if s.kind=='trigger' and s.dependencies:
            raise ValueError('Le déclencheur ne peut pas avoir de dépendance.')
        if set(s.branches)-set(s.dependencies):
            raise ValueError(f'L’étape {s.id} indique une branche hors de ses dépendances.')
        for dep in s.dependencies:
            if dep not in kinds:
                raise ValueError(f'Dépendance absente : {dep}')
            if kinds[dep]=='output':
                raise ValueError(f'La sortie {dep} ne peut pas avoir d’étape suivante.')
            allowed=BRANCHES.get(kinds[dep])
            if allowed and s.branches.get(dep) not in allowed:
                raise ValueError(f'Le lien {dep} → {s.id} doit indiquer une branche parmi {", ".join(allowed)}.')
            if not allowed and dep in s.branches:
                raise ValueError(f'L’étape {dep} n’a pas de branches.')
    nodes = {s.id: s.dependencies for s in workflow.steps}
    visiting, visited = set(), set()
    def visit(key):
        if key not in nodes:
            raise ValueError(f'Dépendance absente : {key}')
        if key in visiting:
            raise ValueError('Le workflow contient un cycle.')
        if key in visited:
            return
        visiting.add(key)
        for dep in nodes[key]:
            visit(dep)
        visiting.remove(key)
        visited.add(key)
    for key in ids:
        visit(key)
