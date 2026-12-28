"No live session, playback service request, or audio synthesis."
| turn reply graph snapshot operation geo update invalid speech |
turn := RwCanvasTurn new.
graph := {#('point' -3 0 'A'). #('point' 3 0 'B'). #('segment' (1 2)). #('midpoint' (1 2) 'M')}.
reply := turn draw: {
    #('rectangle' 45 145 110 58). #('text' 70 158 '起点').
    #('line' 85 235 ((0 0) (50 10) (20 50)) '#2b8a3e').
    #('arrow' 157 174 ((0 0) (48 0))). #('diamond' 210 145 92 58).
    #('ellipse' 205 220 100 46) }.
reply geometry: graph x: 32 y: 291 width: 320.
snapshot := STONJSON toString: reply operation.
operation := STONJSON fromString: snapshot.
speech := RwCanvasSpeech current.
((operation at:'type') = 'draw' and: [(operation at:'draw') size = 6 and: [
    ((operation at:'draw') third at:'color') = '#2b8a3e' and: [
    (((operation at:'geometry') at:'graph') at:'nodes') size = 4 and: [
    (operation includesKey:'steps') not and:[(speech stepsFor:operation) isEmpty]]]]])
        ifFalse:[self error:'Unexpected steps or missing shapes'].
geo := (turn geometry: graph x: 60 y: 60 width: 360) operation.
update := (turn geometry: graph in: 'example') operation.
((geo at:'draw') isEmpty and:[(speech stepsFor:geo) isEmpty and:[
    ((update at:'geometry') at:'target') = 'example' and:[(speech stepsFor:update) isEmpty]]])
        ifFalse:[self error:'Invalid construction'].
invalid := {
    [turn draw:#()].
    [turn draw:(Array new:161 withAll:#('text' 1 2 'x'))].
    [turn draw:#(('delete' 1 2 'id'))].
    [turn draw:#(('line' 1 2 ((1 1) (20 20))))].
    [turn draw:#(('rectangle' 1 2 0 100))].
    [turn geometry:#(('segment' (1 2))) in:'missing'].
    [turn geometry:graph x:0 y:0 width:0].
    [(turn text:'x' x:1 y:2) geometry:graph x:0 y:0 width:200] }.
invalid do:[:test| ([test value. false] on:Error do:[:error|true]) ifFalse:[self error:'Accepted invalid drawing']].
snapshot
