import fs from "node:fs"; import path from "node:path"; import ts from "typescript";
import { fileURLToPath } from "node:url";
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..","..");
const sources=(dir=path.join(repo,"src"))=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?sources(path.join(dir,e.name)):e.name.endsWith(".ts")?[path.join(dir,e.name)]:[]);
export function scanConfigUses(file){
  const text=fs.readFileSync(file,"utf8");
  if(!/configGet|configSet|configBatchUpdate|configsList/.test(text)||file.endsWith("ultimateConfigDependencies.ts")) return [];
  const sf=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);
  const consts=new Map(); const out=[];
  const strOf=(n)=>{ if(!n) return; if(ts.isStringLiteralLike(n)) return n.text; if(ts.isTemplateExpression(n)) return n.head.text+n.templateSpans.map(s=>"${}"+s.literal.text).join(""); if(ts.isIdentifier(n)&&consts.has(n.text)) return consts.get(n.text); if(ts.isParenthesizedExpression(n)||ts.isAsExpression(n)||ts.isNonNullExpression(n)) return strOf(n.expression); };
  sf.forEachChild(function top(n){ if(ts.isVariableStatement(n)) for(const d of n.declarationList.declarations){ if(ts.isIdentifier(d.name)&&d.initializer){const s=strOf(d.initializer); if(s!==undefined) consts.set(d.name.text,s);} } });
  const add=(kind,cat,item,node)=>out.push({kind,cat,item,line:sf.getLineAndCharacterOfPosition(node.getStart()).line+1,file:path.relative(repo,file)});
  const calleeName=(c)=>ts.isIdentifier(c.expression)?c.expression.text:ts.isPropertyAccessExpression(c.expression)?c.expression.name.text:undefined;
  (function walk(n){
    if(ts.isCallExpression(n)){
      let name=calleeName(n), args=[...n.arguments];
      if(name==="call"&&ts.isPropertyAccessExpression(n.expression)){ const inner=n.expression.expression; name=ts.isPropertyAccessExpression(inner)?inner.name.text:ts.isIdentifier(inner)?inner.text:undefined; args=args.slice(1);}
      if(["configGet","configSet"].includes(name)) { add("call",strOf(args[0]),strOf(args[1]),n); }
      else if(name==="settings"&&args.length) add("call",strOf(args[0]),undefined,n);
      else if(["address","sockets"].includes(name)&&args.length) add("call",undefined,strOf(args[0]),n); // local readers of one category's items
      else if(name==="put"&&args.length>=2) add("call",strOf(args[0]),strOf(args[1]),n);
    }
    if(ts.isPropertyAssignment(n)&&ts.isComputedPropertyName(n.name)&&ts.isObjectLiteralExpression(n.initializer)){
      const cat=strOf(n.name.expression);
      if(cat!==undefined){ add("category",cat,undefined,n); for(const p of n.initializer.properties) if(ts.isPropertyAssignment(p)){ const k=ts.isComputedPropertyName(p.name)?strOf(p.name.expression):(ts.isStringLiteralLike(p.name)||ts.isIdentifier(p.name))?p.name.text:undefined; if(k!==undefined&&typeof k==="string") add("key",cat,k,p);} }
    }
    if(ts.isElementAccessExpression(n)){
      const key=strOf(n.argumentExpression);
      if(key!==undefined) add("access",undefined,key,n);
    }
    if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&/STORES?$|CATEGOR/i.test(n.name.text)&&n.initializer){ const a=ts.isArrayLiteralExpression(n.initializer)?n.initializer.elements:ts.isAsExpression(n.initializer)&&ts.isArrayLiteralExpression(n.initializer.expression)?n.initializer.expression.elements:[n.initializer]; for(const e of a){const s=strOf(e); if(s!==undefined) add("category",s,undefined,e);} }
    n.forEachChild(walk);
  })(sf);
  return out;
}
export const scanAll=()=>sources().flatMap(scanConfigUses);

