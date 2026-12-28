"Offline protocol check. Temporary synthetic board, no live turn or cloud request."
| board other id service speech file operation step1 step2 reply request result basic |
board := (SHA256 hashMessage: UUID new asString utf8Encoded) hex.
other := (SHA256 hashMessage: UUID new asString utf8Encoded) hex.
id := board first: 32.
service := RwCanvasService new.
speech := RwCanvasSpeech current.
file := speech manifest: board turn: id.
file exists ifTrue: [self error: 'Unexpected test collision'].
[
    step1 := {'先画底边。'. #('leg')}.
    step2 := {'再看这个角。'. #('corner')}.
    operation := (RwCanvasResponse new text:'演示' position:{'x'->0. 'y'->0} asDictionary;
        explain:{step1. step2}) operation.
    reply := {'id'->id. 'status'->'completed'. 'operation'->operation} asDictionary.
    speech remember: reply board: board.
    request := [:key :action :index |
        service process: {'action'->action. 'board'->key. 'id'->id. 'index'->index} asDictionary].
    result := request value:board value:'playback' value:0.
    (result first = 200 and: [
        ((result second at:'steps') second at:'caption') = step2 first and: [
        ((result second at:'steps') first at:'focus') = step1 second ] ])
        ifFalse:[self error:'Playback metadata mismatch'].
    ((request value:other value:'playback' value:0) first = 404 and: [
        (request value:other value:'speech' value:0) first = 404 and: [
        (request value:board value:'speech' value:2) first = 400 and: [
        (request value:board value:'speech' value:-1) first = 400 ] ] ])
        ifFalse:[self error:'Board scope or step index not enforced'].
    basic := speech stepsFor: {'type'->'addText'. 'text'->('先看左边。',String lf,'再看右边。')} asDictionary.
    (basic size = 2 and: [ (speech spoken:'∠A=90°') includesSubstring:'等于' ])
        ifFalse:[self error:'Plain text segmentation'].
    { [speech downloadConfig:'http://example.org/example.mp3'].
      [speech downloadConfig:'https://data.aliyuncs.com/test',String lf,'injected'].
      [RwCanvasResponse new explain:{ {''. #()} }].
      [RwCanvasResponse new explain:{ { 'demo'. 1} }] } do:[:probe|
        ([probe value. false] on:Error do:[:e|true]) ifFalse:[self error:'Unsafe request accepted']].
] ensure: [file isFile ifTrue:[file ensureDelete]].
'Canvas playback protocol passed'
