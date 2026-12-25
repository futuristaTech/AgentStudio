"""Build the SKILL.md accepted by the verified Hermes skill_create contract."""
import json
from app.models import CustomSkill

def skill_markdown(skill: CustomSkill) -> str:
    # JSON quoted strings are valid YAML scalars, including quotes/newlines.
    text='---\nname: '+json.dumps(skill.name,ensure_ascii=False)+'\ndescription: '+json.dumps(skill.description,ensure_ascii=False)+'\n---\n\n'+skill.instructions.rstrip()+'\n'
    if len(text)>100000:
        raise ValueError('Le fichier SKILL.md complet dépasse la limite Hermes de 100 000 caractères.')
    return text
