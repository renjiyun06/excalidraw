"Uses private canvas objects and a synthetic WAV. No session invocation or provider traffic."
| check packet sample block job fake service count bytes text frame result maxBytes maxMillis minBytes rejection modern |
check := [:ok|ok ifFalse:[self error:'Voice input check failed']].
sample := [:total| | wav |
    wav := ByteArray new:total.
    wav replaceFrom:1 to:44 with:#[82 73 70 70 0 0 0 0 87 65 86 69 102 109 116 32 16 0 0 0 1 0 1 0 128 62 0 0 0 125 0 0 2 0 16 0 100 97 116 97 0 0 0 0] startingAt:1.
    wav unsignedLongAt:5 put:(total - 8) bigEndian:false.
    wav unsignedLongAt:41 put:(total - 44) bigEndian:false.
    wav ].
packet := [:size| {'id'->(String new:32 withAll:$a). 'board'->(String new:64 withAll:$b).
    'sessionId'->'test'. 'preview'->'/9j/AA=='. 'action'->'submitVoice'.
    'scene'->{ 'elements'->#(). 'changes'->Dictionary new } asDictionary.
    'voiceBytes'->size} asDictionary].
block := [:pcm :index| | first |
    first := index * 512000 + 1.
    {'index'->index. 'data'->(pcm copyFrom:first to:((first+511999) min:pcm size)) base64Encoded} asDictionary].
service := RwCanvasService new.
modern := Rewire relay respondsTo:#validateIntegrationVoice:.
minBytes := modern ifTrue:[4844] ifFalse:[9644].
maxMillis := (Rewire relay respondsTo:#integrationVoiceMaxMillis)
    ifTrue:[Rewire relay integrationVoiceMaxMillis] ifFalse:[60000].
maxBytes := (Rewire relay respondsTo:#integrationVoiceMaxBytes)
    ifTrue:[Rewire relay integrationVoiceMaxBytes] ifFalse:[500000000 min: 44 + (maxMillis * 32)].
check value:maxBytes = (500000000 min: 44 + (maxMillis * 32)).
"A bad preview stops accepted lengths before looking up any session."
rejection := [:size | | input |
    input := packet value:size.
    input at:'preview' put:''.
    (service prepareVoice:input on:(input at:'board')) second at:'error' ].
{ minBytes - 2. 9645. maxBytes + 2 } do: [:size |
    check value:(rejection value:size) = 'invalid-voice' ].
{ minBytes. 9644. maxBytes } do: [:size |
    check value:(rejection value:size) = 'invalid-scene' ].
check value:(rejection value:(44 + (61000 * 32))) =
    (maxMillis >= 61000 ifTrue:['invalid-scene'] ifFalse:['invalid-voice']).
frame := packet value:32044.
(frame at:'scene') at:'voiceTranscript' put:'forged'.
check value:(service process:frame) first = 400.
"Keep the installer test small. Full five-hour conversion runs in the client tests."
modern ifTrue:[
    bytes := sample value:4844.
    bytes unsignedLongAt:25 put:8000 bigEndian:false.
    bytes unsignedLongAt:29 put:16000 bigEndian:false.
    job := RwCanvasVoice new prepare:(packet value:bytes size).
    check value:(job accept:(block value:bytes value:0)).
    check value:(job status at:'phase') = 'transcribing'.
    job cancel ].
bytes := sample value:(maxBytes min: (44 + (61000 * 32))).
job := RwCanvasVoice new prepare:(packet value:bytes size).
check value:(job accept:(block value:bytes value:1)) not.
0 to:(bytes size - 1) // 512000 do:[:i|
    check value:(job accept:(block value:bytes value:i)).
    check value:(job accept:(block value:bytes value:i)) not ].
check value:(job status at:'phase') = 'transcribing'.
fake := [:blob :active|
    check value:active value.
    check value:(modern
        ifTrue:[Rewire relay validateIntegrationVoice:(blob at:#bytes)]
        ifFalse:[Rewire relay validateVoice:(blob at:#bytes)]) = (maxMillis min:61000).
    '从 A 点作高' ].
text := job recognizeUsing:fake.
check value:text = '从 A 点作高'.
check value:(job instVarNamed:'bytes') isNil.
count := 0.
job publish:text using:[:turn :session |
    count := count + 1.
    turn complete:'completed'.
    true ].
check value:count = 1.
check value:(job status at:'status') = 'completed'.
bytes := sample value:32044.
{ 200000. 200001 } do: [:length |
    job := RwCanvasVoice new prepare:(packet value:bytes size).
    check value:(job accept:(block value:bytes value:0)).
    job publish:(String new:length withAll:$a) using:[:turn :session |
        check value:turn voice size = length. false].
    check value:(job status at:'status') = (length = 200000
        ifTrue:['unavailable'] ifFalse:['transcription-failed']) ].
job := RwCanvasVoice new prepare:(packet value:bytes size).
check value:(job accept:(block value:bytes value:0)).
job publish:text using:[:turn :session |
    check value:turn voice = text.
    check value:((STONJSON fromString:turn overview) at:'voiceTranscript') = text.
    check value:(turn scene at:'elements') isEmpty.
    count := count + 1.
    false].
check value:count = 2.
check value:(job status at:'status') = 'unavailable'.
job := RwCanvasVoice new prepare:(packet value:bytes size).
check value:(job accept:(block value:bytes value:0)).
result := job recognizeUsing:[:blob :active|job cancel. check value:active value not. text].
job publish:result using:[:t :s|count := count+1. true].
check value:(job status at:'status') = 'cancelled'.
check value:count = 2.
job := RwCanvasVoice new prepare:(packet value:bytes size).
check value:(job accept:(block value:bytes value:0)).
job publish:nil using:[:t :s|count := count+1. true].
check value:(job status at:'status') = 'transcription-failed'.
job := RwCanvasVoice new prepare:(packet value:bytes size).
bytes at:1 put:0.
check value:(job accept:(block value:bytes value:0)) not.
check value:(job status at:'status') = 'invalid-voice'.
job := RwCanvasVoice new prepare:(packet value:bytes size).
job instVarNamed:'started' put:Time millisecondClockValue-95000.
check value:(job status at:'phase') = 'uploading'.
job instVarNamed:'started' put:Time millisecondClockValue - 300001.
check value:(job status at:'status') = 'expired'.
check value:(job instVarNamed:'bytes') isNil.
check value:count = 2.
'PASS ', maxMillis asString, 'ms limit, ordered blocks, transcript, empty scene, busy, cancellation, invalid audio, expiry'
