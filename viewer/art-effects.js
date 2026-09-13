// Shared low-cost grading controls; zero values leave the image unchanged.
export const ART_EFFECTS = {
  shadows:['Shadows',-1,1,0], highlights:['Highlights',-1,1,0],
  temperature:['Temperature',-1,1,0], vibrance:['Vibrance',-1,1,0],
  vignette:['Vignette',0,1,0], bloom:['Bloom',0,3,0],
  bloomRadius:['Bloom radius',0,1,.35], bloomThreshold:['Bloom threshold',0,4,1]
};
export function artEffectsPanel(container, prefix, changed) {
  const inputs = {};
  for (const [key,[title,min,max,value]] of Object.entries(ART_EFFECTS)) {
    const label = document.createElement('label'), input = document.createElement('input'), output = document.createElement('output');
    label.className = 'art-effect-field'; label.append(document.createTextNode(title));
    input.id = `${prefix}-${key}`; input.type = 'range'; input.min = min; input.max = max; input.step = '.01'; input.value = value;
    output.textContent = input.value;
    input.oninput = () => { output.textContent = input.value; changed(); }; inputs[key] = input;
    label.append(input,output); container.append(label);
  }
  return {
    values: () => Object.fromEntries(Object.entries(inputs).map(([key,input])=>[key,Number(input.value)])),
    set(values = {}) { for (const [key,input] of Object.entries(inputs)) { input.value = values[key] ?? ART_EFFECTS[key][3]; input.nextElementSibling.textContent = input.value; } }
  };
}
