import {PHOTO_STYLES,PHOTO_PRESETS,photoStyles} from './photo-image-effects.js';

export function photoEffectsPanel(container, changed) {
  let value = [];
  const preset = document.createElement('select'); preset.setAttribute('aria-label','Image effect preset');
  preset.add(new Option('Choose finish…',''));
  for (const name of Object.keys(PHOTO_PRESETS)) preset.add(new Option(name,name));
  const kind = document.createElement('select'); kind.setAttribute('aria-label','Effect type');
  PHOTO_STYLES.forEach(name => kind.add(new Option(name,name)));
  const add = document.createElement('button'); add.textContent = 'Add effect';
  const list = document.createElement('div');
  container.append(preset,kind,add,list);
  const emit = () => changed(structuredClone(value));
  const set = next => { value = photoStyles(next); render(); };
  preset.onchange = () => { if (preset.value) { set(PHOTO_PRESETS[preset.value]); emit(); preset.value = ''; } };
  add.onclick = () => { if (value.length < 12) { set([...value,{type:kind.value}]); emit(); } };
  function render() {
    add.disabled = value.length >= 12;
    list.replaceChildren(...value.map((effect,index) => {
      const section = document.createElement('details'); section.className = 'panel-section';
      const title = document.createElement('summary'); title.textContent = effect.type; section.append(title);
      const body = document.createElement('div'); body.className = 'panel-section-body'; section.append(body);
      const fields = {enabled:['Visible','checkbox'],color:['Color','color'],color2:['Second color','color'],size:['Size at 1024px','number',0,100,1],falloff:['Falloff','number',.1,8,.1],opacity:['Opacity','range',0,1,.01],x:['Offset X','number',-200,200,1],y:['Offset Y','number',-200,200,1],angle:['Angle','number',-180,180,1],clipped:['Clip to model','checkbox']};
      for (const [key,[text,type,min,max,step]] of Object.entries(fields)) {
        if (key === 'color2' && effect.type !== 'Gradient overlay') continue;
        const label = document.createElement('label'), input = document.createElement('input');
        label.textContent = text; input.type = type; input.setAttribute('aria-label',`${effect.type} ${text}`);
        if (min !== undefined) { input.min = min; input.max = max; input.step = step; }
        if (type === 'checkbox') input.checked = effect[key]; else input.value = effect[key];
        input.oninput = () => {
          const next = type === 'checkbox' ? input.checked : type === 'color' ? input.value : Number(input.value);
          if (!input.checkValidity()) return;
          value[index][key] = next; value = photoStyles(value); emit();
        };
        label.append(input); body.append(label);
      }
      for (const [text,offset] of [['↑',-1],['↓',1],['Delete',0]]) {
        const button = document.createElement('button'); button.textContent = text;
        button.setAttribute('aria-label',`${text} ${effect.type}`);
        button.disabled = offset && !value[index+offset];
        button.onclick = () => {
          if (offset) [value[index],value[index+offset]] = [value[index+offset],value[index]]; else value.splice(index,1);
          render(); emit();
        }; body.append(button);
      }
      return section;
    }));
  }
  return {get:()=>structuredClone(value),set};
}
