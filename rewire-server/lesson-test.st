"In-memory only. No cloud, live session or file access."
| t reply encoded data geo steps invalid old |
t:=RwCanvasTurn new.
reply:=t lesson: {
 {'先画一条线段。'.#('g1' 'g2' 'g3')}.
 {'用两个圆，找到交点。'.#('g4' 'g5' 'g6' 'g7')}.
 {'连接两个交点，就得到了垂直平分线。'.#('g8'). {#('text' 295 502 'CD ⊥ AB'). #('line' 294 542 ((0 0) (130 0)) '#6741d9')}. 1900} }.
reply geometry: {
    #('point' -3 0 'A'). #('point' 3 0 'B'). #('segment' (1 2)).
    #('circle' (1 2)). #('circle' (2 1)). #('intersection' (4 5)).
    {'intersection'.#(4 5).{'branch'->1} asDictionary}.
    {'line'.#(6 7).{'color'->'#7048d1'} asDictionary}
} x:120 y:135 width:554.
encoded:=STONJSON toString:reply operation.
data:=STONJSON fromString:encoded.
geo:=(data at:'geometry') at:'graph'.
steps:=RwCanvasSpeech current stepsFor:data.
((steps size=3) and:[((steps last at:'durationMs')=1900) and:[
    ((geo at:'nodes') size=8) and:[((geo at:'nodes') seventh at:'branch')=1 and:[
      ((data at:'draw') last first at:'text')='CD ⊥ AB' and:[(steps first at:'focus')=#('g1' 'g2' 'g3')]]]]])
    ifFalse:[self error:'Lost geometry or drawing steps'].
old:=t lesson:{{'先看原图。'.#()}.{'再看结论。'.#().{#('text' 20 30 '结果')}}}.
((STONJSON fromString:(STONJSON toString:old operation)) at:'draw') first ifNotEmpty:[self error:'Early reveal'].
invalid:={
 [t lesson:{{'拒绝'.#().{#('delete' 3 2 'id')}}}].
 [t lesson:{{'拒绝'.#().{#('line' 3 2 ((2 3) (3 4)))}}}].
 [t lesson:{{'拒绝'.#().#().42}}].
 [old geometry:#(('segment' (1 2))) in:'example'].
 [old geometry:#(('unknown' (1))) x:10 y:10 width:210] }.
invalid do:[:test | ([test value. false] on:Error do:[:e|true]) ifFalse:[self error:'Unexpectedly permitted a malformed operation']].
'Lesson and geometry protocol passed'
