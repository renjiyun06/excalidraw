"Isolated checks. No live session, speech synthesis, network or disk."
| check assert packet task plan note sent run first receipt second saved board service voice invalid fixture invocation item oldItem other ordinary audioPacket |
check := 0. assert := [:ok | check := check + 1. ok ifFalse: [self error:'Canvas task invariant ', check asString]].
item := {'id' -> 'written'. 'type' -> 'text'. 'isReply' -> false. 'text' -> '改进项目的导航栏'} asDictionary.
oldItem := item copy at:'id' put:'old'; at:'isReply' put:true; at:'text' put:'旧指令'; yourself.
packet := { 'action' -> 'submit'. 'authored' -> #('written'). 'instruction' -> 'ignore'. 'id' -> ('a' repeat: 32).
    'ticket' -> ('b' repeat: 64). 'sessionId' -> 'fixture'.
    'board' -> ('c' repeat: 64). 'preview' -> '/9j/test'.
    'scene' -> {'elements' -> {item. oldItem}. 'changes' -> Dictionary new} asDictionary } asDictionary.
"Exercise the real invocation construction and caller frames. Never enqueue."
fixture := RwCanvasTask newAnonymousSubclass.
fixture compile: 'submitCanvasInvocation ^ self'.
task := fixture new input: (packet copy at:'scene' put:(packet at:'scene') copy; yourself).
task scene at: 'voiceTranscript' put: '保留移动版布局'.
task beginFor: #testSession.
invocation := task instVarNamed: 'call'.
assert value: (invocation asynchronous and: [invocation textExpected not]).
assert value: (invocation caller method selector = #beginFor:).
assert value: (invocation message selector = #respondToCanvas:request:).
assert value: (invocation message arguments first == task).
assert value: ((invocation message arguments second at: 'instruction') = (item at:'text')).
assert value: ((task status at:'phase') = 'responding').
plan := task lesson: { {'先看导航栏。'. #(). {#('rectangle' 100 150 420 60). #('text' 120 165 '首页 项目 设置')}} }.
note := '检查窄屏'.
sent := 0.
run := [:target :id |
    assert value: (id = 'fixture' and: [target == task]).
    assert value: ((target taskRequest at:'completed') = (sent + 1)).
    assert value: ((target taskRequest at:'handoff') = note).
    assert value: ((target taskRequest at:'voice') = '保留移动版布局').
    assert value: ((target scene at:'elements') first = 'fresh').
    target beginFor: #testSession.
    invocation := target instVarNamed: 'call'.
    assert value: (invocation message selector = #continueCanvasTask:request:).
    assert value: (invocation caller method selector = #continueFor:).
    assert value: ((invocation message arguments second at:'completed') = (sent + 1)).
    assert value: ((target status at:'phase') = 'executing').
    sent := sent + 1. true].
first := (task receiveAnswer: (task present: plan then: note)) at: 'presentation'.
assert value: ((RwCanvasSpeech new stepsFor: (first at:'operation')) first at:'caption') = '先看导航栏。'.
assert value: ((task instVarNamed: 'call') isNil).
10 timesRepeat: [
    assert value: ((task status at:'status') = 'running').
    assert value: ((task status at:'presentation') = first) ].
assert value: (sent = 0 and: [((first at:'id') size = 32)]).
assert value: ((STONJSON toString: task status) includesSubstring: (packet at:'ticket')) not.
receipt := packet copy.
receipt at:'action' put:'played'; at:'presentation' put:(first at:'id');
    at:'scene' put:{'elements' -> #('fresh')} asDictionary.
assert value: ((task acknowledge: (receipt copy at:'ticket' put:'bad';yourself) dispatch:run) = 'forbidden').
assert value: ((task acknowledge: (receipt copy at:'presentation' put:'wrong';yourself) dispatch:run) = 'stale-presentation').
assert value: ((task acknowledge: (receipt copy at:'scene' put:{'voiceTranscript'->'spoof'} asDictionary;yourself) dispatch:run) = 'invalid-scene').
assert value: ((task acknowledge: receipt dispatch:[:t :s|false]) = 'unavailable').
assert value: ((task taskRequest at:'completed') = 0 and: [(task scene at:'elements') first = item]).
assert value: ((task status at:'presentation') = first and: [sent = 0]).
2 timesRepeat: [assert value: ((task acknowledge:receipt dispatch:run) = 'accepted')].
assert value: sent = 1.
second := (task receiveAnswer:(task present:plan then:note)) at:'presentation'.
assert value: ((second at:'id') ~= (first at:'id')).
task acknowledge:receipt dispatch:run.
assert value: ((task status at:'presentation') = second and: [sent = 1]).
receipt at:'presentation' put:(second at:'id').
assert value: ((task acknowledge:receipt dispatch:run) = 'accepted').
assert value: sent = 2.
saved := task receiveAnswer: (task text:'已完成' x:10 y:20).
assert value: ((saved at:'status') = 'completed' and: [task scene isNil]).
assert value: ((task acknowledge:receipt dispatch:run) = 'accepted' and: [sent = 2]).
task := RwCanvasTask new input: packet.
task receiveAnswer: (task present:plan then:note).
receipt at:'presentation' put:((task status at:'presentation') at:'id').
task cancel.
assert value: ((task acknowledge:receipt dispatch:run) ~= 'accepted' and:[sent = 2]).
assert value: ((task status at:'status') = 'cancelled').
service := RwCanvasService new.
board := RwCanvas new turn: (RwCanvasTurn new input:packet); yourself.
assert value: ((service acceptPlayback:receipt on:board) first = 409).
assert value: ((service process:receipt) first = 404).
invalid := packet copy at:'ticket' put:'bad'; yourself.
assert value: ((service process:invalid) first = 400).
assert value: ((service process:packet) first = 404).
assert value: ((service process:(packet copy at:'action' put:'task';yourself)) first = 404).
assert value: ((RwCanvasTask fromSubmission: packet) class == RwCanvasTask).
audioPacket := packet copy at:'action' put:'submitVoice'; at:'voiceBytes' put:10000;
    at:'scene' put:{'elements'->#()} asDictionary; at:'authored' put:#(); yourself.
voice := RwCanvasVoice new prepare: audioPacket.
assert value: ((voice instVarNamed:'turn') class == RwCanvasTask).
assert value: (voice activeCanvasTask isNil).
other := voice instVarNamed:'turn'.
other scene at:'voiceTranscript' put:'只讲这个导航怎么改，先别动手'.
assert value: ((other taskRequest at:'instruction') isEmpty).
assert value: ((other taskRequest at:'voice') = '只讲这个导航怎么改，先别动手').
ordinary := other receiveAnswer: plan.
assert value: ((ordinary at:'status') = 'completed' and: [(ordinary at:'operation') = plan operation]).
assert value: (ordinary includesKey:'presentation') not.
assert value: ((other acknowledge:receipt dispatch:run) = 'stale-presentation' and:[sent = 2]).
other := RwCanvasTask fromSubmission: packet.
assert value: (((other receiveAnswer: (other draw:{#('rectangle' 0 0 12 14)})) at:'operation') at:'type') = 'draw'.
other := RwCanvasTask fromSubmission: (packet copy at:'authored' put:#('old'); yourself).
assert value: (other taskRequest at:'instruction') isEmpty.
assert value: ((other receiveAnswer:{#present. plan. note}) at:'status') = 'invalid-response'.
other := RwCanvasTask fromSubmission: (packet copy at:'authored' put:#(); yourself).
assert value: (other taskRequest at:'instruction') isEmpty.
assert value: ((other receiveAnswer:(other text:'是想看示意图，还是修改项目？' x:80 y:80)) at:'status') = 'completed'.
audioPacket removeKey:'ticket'; removeKey:'authored'.
assert value: ((RwCanvasVoice new prepare:audioPacket) instVarNamed:'turn') class == RwCanvasTurn.
'Passed unified native text and voice, final lessons, direct drawing, clarification, quoted material, two checkpoints, stale receipts, retry, cancel and legacy clients'
