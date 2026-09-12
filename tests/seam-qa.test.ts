import { describe, expect, it } from 'vitest';
import { scanStageIssues, compareStageGeometry } from '../viewer/seam-qa.js';

const box=(name:string,pos:number[],size=[2,2,2],extra={})=>({name,pos,size,...extra});
const prop=(parts:any[],extra={})=>({action:'build',args:{kind:'prop',center:[0,0,0],parts,...extra}});
describe('local seam checks',()=>{
  it('compares exact readback and refuses rounded, ambiguous or truncated evidence',()=>{
    const ops=[prop([box('a',[3,4,5],[2,2,2],{id:'a'})])];
    const part={name:'a',buildkitId:'a',shape:'Block',exactSize:[2,2,2],cframe:[3,4,5,1,0,0,0,1,0,0,0,1]};
    const dump={coverage:'complete',parts:[part]};
    expect(compareStageGeometry(ops,dump).clean).toBe(true);
    expect(compareStageGeometry(ops,{...dump,truncated:true}).clean).toBe(false);
    expect(compareStageGeometry(ops,{...dump,parts:[{...part,cframe:undefined}]}).coverage).toBe('partial');
    expect(compareStageGeometry(ops,{...dump,parts:[part,part]}).clean).toBe(false);
    expect(compareStageGeometry(ops,{...dump,parts:[{...part,cframe:[3.1,4,5,1,0,0,0,1,0,0,0,1]}]}).issues).toHaveLength(1);
  });
  it('matches unsupported readback by unique identity but keeps the comparison unchecked',()=>{
    const ops=[prop([box('mesh',[0,0,0],[2,2,2],{id:'mesh',shape:'ball'})])];
    const result=compareStageGeometry(ops,{coverage:'complete',parts:[{name:'mesh',buildkitId:'mesh',shape:'Ball',exactSize:[2,2,2]}]});
    expect(result.extraParts).toEqual([]);
    expect(result.issues).toEqual([]);
    expect(result.unchecked).toBe(1);
    expect(result.coverage).toBe('partial');
    expect(result.clean).toBe(false);
  });
  it('measures a gap and offers a full-part explicit repair without mutating input',()=>{
    const ops=[prop([box('left',[0,0,0]),box('right',[2.25,0,0])])];
    const before=JSON.stringify(ops),scan=scanStageIssues(ops);
    expect(scan.counts.total).toBe(1);
    expect(scan.issues[0].gap).toBeCloseTo(.25);
    expect(scan.issues[0].fix?.patch).toEqual(box('right',[2,0,0]));
    expect(JSON.stringify(ops)).toBe(before);
    ops[0].args.parts[1]=scan.issues[0].fix!.patch;
    expect(scanStageIssues(ops).counts.total).toBe(0);
  });
  it('does not suppress a broken far-end seam when models touch elsewhere',()=>{
    const ops=[prop([box('A0',[0,0,0]),box('A1',[0,0,10])]),prop([box('B0',[2,0,0]),box('B1',[2.3,0,10])])];
    expect(scanStageIssues(ops).issues.some(i=>Math.abs(i.gap!-.3)<1e-6)).toBe(true);
  });
  it('uses rotated faces rather than treating AABB overlap as a contact',()=>{
    const rot=[0,45,0],d=2.25/Math.sqrt(2);
    const scan=scanStageIssues([prop([box('a',[0,0,0],[2,2,2],{rot}),box('b',[d,0,-d],[2,2,2],{rot})])]);
    expect(scan.issues[0].gap).toBeCloseTo(.25);
  });
  it('accepts touch, rejects dangling rules, and honors declared clearance',()=>{
    const parts=[box('a',[0,0,0]),box('b',[2.25,0,0])];
    const rule={id:'seam',type:'clearance',a:{part:'a',point:[1,0,0]},b:{part:'b',point:[-1,0,0]},min:.2,max:.3};
    expect(scanStageIssues([prop(parts,{connections:[rule]})]).counts.total).toBe(0);
    expect(scanStageIssues([prop(parts,{connections:[{...rule,type:'touch'}]})]).counts.errors).toBe(1);
    expect(scanStageIssues([prop(parts,{connections:[{...rule,a:{part:'missing',point:[0,0,0]}}]})]).issues.some(i=>i.type==='invalid-connection')).toBe(true);
  });
  it('checks cylinder LOCAL X endpoints and refuses locked repair',()=>{
    const scan=scanStageIssues([prop([box('a',[0,0,0],[2,2,2],{shape:'cylinder',rot:[0,0,90]}),box('b',[0,2.2,0],[2,2,2],{shape:'cylinder',rot:[0,0,90],locked:true})])]);
    expect(scan.issues[0].type).toBe('endpoint-gap');
    expect(scan.issues[0].gap).toBeCloseTo(.2);
    expect(scan.issues[0].fix).toBeUndefined();
  });
  it('keeps thin blockers as seam hints and does not auto-move through them',()=>{
    const scan=scanStageIssues([prop([
      box('a',[0,0,0]),
      box('b',[2.25,0,0]),
      box('thin-trim',[1.125,0,0],[.05,.5,2]),
    ])]);
    const issue=scan.issues.find((candidate)=>Math.abs(candidate.gap!-.25)<1e-6)!;
    expect(issue.classification).toBe('seam');
    expect(issue.confidence).toBe('hint');
    expect(issue.hint).toMatch(/partial/);
    expect(issue.fix).toBeUndefined();
  });
  it('does not treat a cylinder OBB corner as an intervening blocker',()=>{
    const scan=scanStageIssues([prop([
      box('a',[0,0,0]),
      box('b',[2.25,0,0]),
      box('offset-cylinder',[1.125,.9,.9],[.2,2,2],{shape:'cylinder'}),
    ])]);
    const issue=scan.issues.find((candidate)=>Math.abs(candidate.gap!-.25)<1e-6)!;
    expect(issue.classification).toBe('seam');
    expect(issue.confidence).toBe('measured');
    expect(issue.fix?.patch.pos).toEqual([2,0,0]);
  });
  it('does not call named stairs intentional without real support contact',()=>{
    const missing=scanStageIssues([prop([
      box('step-low',[0,0,0]),
      box('step-high',[2.25,1,0]),
    ])]);
    const missingIssue=missing.issues[0];
    expect(missingIssue.classification).toBe('seam');
    expect(missingIssue.confidence).toBe('hint');
    expect(missingIssue.fix).toBeUndefined();

    const horizontal=scanStageIssues([prop([
      box('tread-left',[0,0,0]),
      box('tread-right',[2.25,0,0]),
    ])]);
    expect(horizontal.issues[0].classification).toBe('seam');
    expect(horizontal.issues[0].confidence).toBe('hint');
    expect(horizontal.issues[0].fix).toBeUndefined();

    const rotatedSupport=scanStageIssues([prop([
      box('step-low',[0,0,0]),
      box('step-high',[2.25,1,0]),
      box('rotated-support',[2.25,-.24,0],[2,.5,2],{rot:[0,20,0]}),
    ])]);
    const rotatedIssue=rotatedSupport.issues.find((candidate)=>Math.abs(candidate.gap!-.25)<1e-6)!;
    expect(rotatedIssue.classification).toBe('seam');
    expect(rotatedIssue.confidence).toBe('hint');
    expect(rotatedIssue.fix).toBeUndefined();

    const supported=scanStageIssues([prop([
      box('step-low',[0,0,0]),
      box('step-high',[2.25,1,0]),
      box('aligned-support',[2.25,-.5,0],[2,1,2]),
    ])]);
    const supportedIssue=supported.issues.find((candidate)=>candidate.a.partIndex===0&&candidate.b?.partIndex===1)!;
    expect(supportedIssue.type).toBe('clearance');
    expect(supportedIssue.classification).toBe('next-tread-support');
    expect(supportedIssue.fix).toBeUndefined();
  });
  it('reports classification exhaustion as partial and removes its repair hint',()=>{
    const scan=scanStageIssues([prop([box('a',[0,0,0]),box('b',[2.25,0,0]),box('trim',[1.125,0,0],[.05,.5,2])])],{maxClassificationChecks:1});
    expect(scan.coverage.classificationBudgetExceeded).toBe(true);
    expect(scan.coverage.status).toBe('partial');
    expect(scan.issues.find((candidate)=>Math.abs(candidate.gap!-.25)<1e-6)?.fix).toBeUndefined();
  });
  it('invalidates intentional fingerprints after transforms',()=>{
    const ops=[prop([box('a',[0,0,0]),box('b',[2.25,0,0])])];
    const id=scanStageIssues(ops).issues[0].id;
    ops[0].args.parts[1].pos[0]=2.3;
    expect(scanStageIssues(ops).issues[0].id).not.toBe(id);
  });
  it('reports total beyond display cap, budgets, and unsupported shapes honestly',()=>{
    const parts=Array.from({length:1250},(_,i)=>box('p'+i,[i*2.25,0,0]));
    const full=scanStageIssues([prop(parts)],{maxIssues:25});
    expect(full.counts.total).toBe(1249);expect(full.counts.shown).toBe(25);
    expect(full.coverage.resultsTruncated).toBe(true);
    expect(scanStageIssues([prop(parts)],{maxPairs:10}).coverage.budgetExceeded).toBe(true);
    expect(scanStageIssues([prop([box('ball',[0,0,0],[2,2,2],{shape:'ball'})])]).coverage.status).toBe('partial');
  });
});
