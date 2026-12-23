"use strict";
const string={type:'string'},integer={type:'integer'},bool={type:'boolean'};
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const array=items=>({type:'array',items});
const source=object({title:string,url:string,claim:string});
const question=object({question_text:string,difficulty:integer,answer:string,answer_text:string});
const draft=object({title:string,content:string,author:string,quote:string,sources:array(source),image_title:string,image_lines:array(string),image_note:string,missing_facts:array(string)});
const problem=object({...draft.properties,question:string,answer:string,solution:string,teaching_point:string});
const methodDraft=object({title:string,method_name:string,explanation:string,application:string,benefit:string,sources:array(source),missing_facts:array(string)});
const curiosityDraft=object({title:string,application_name:string,hook:string,explanation:string,connection:string,image_prompt:string,sources:array(source),missing_facts:array(string)});
const material=object({title:string,content:string,scope_note:string,sources:array(source),questions:array(question)});
const materialQuestion=object({...question.properties,section:string});
const naturalMaterial=object({...material.properties,grade:string,topic:string,format:string,duration:integer,
  theory:array(object({title:string,text:string})),examples:array(question),questions:array(materialQuestion),missing_facts:array(string)});
const solver=object({solutions:array(object({index:integer,answer:string,solution:string,valid:bool,issue:string})),scope_valid:bool,scope_issues:string});
const review=object({passed:bool,score:integer,feedback:string,issues:array(string),missing_facts:array(string),duplicate:bool});
const reviewWithSources=object({...review.properties,source_checks:array(object({url:string,verified:bool,reason:string}))});
const imageReview=object({image_ok:bool,visible_text:string,issues:array(string)});
function validate(schema,value,at='result'){
  if(schema.type==='object'){
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error(at+' phải là đối tượng');
    for(const key of schema.required)if(!Object.hasOwn(value,key))throw Error(at+' thiếu '+key);
    for(const [key,item] of Object.entries(value)){if(!schema.properties[key])throw Error(at+' có trường ngoài mẫu '+key);validate(schema.properties[key],item,at+'.'+key);}
  }else if(schema.type==='array'){
    if(!Array.isArray(value))throw Error(at+' phải là danh sách');for(const item of value)validate(schema.items,item,at+'[]');
  }else if(schema.type==='integer'?!Number.isInteger(value):schema.type==='boolean'?typeof value!=='boolean':typeof value!==schema.type)throw Error(at+' sai kiểu dữ liệu');
  return value;
}
module.exports={draft,problem,methodDraft,curiosityDraft,material,naturalMaterial,solver,review,reviewWithSources,imageReview,validate};
