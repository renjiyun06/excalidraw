"Uses private canvas objects and a synthetic WAV. No session invocation or provider traffic."
| check packet sample block job fake service count bytes text frame result |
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
check value:(service process:(packet value:1920046)) first = 400.
frame := packet value:32044.
(frame at:'scene') at:'voiceTranscript' put:'forged'.
check value:(service process:frame) first = 400.
bytes := sample value:1920044.
job := RwCanvasVoice new prepare:(packet value:bytes size).
check value:(job accept:(block value:bytes value:1)) not.
0 to:3 do:[:i|
    check value:(job accept:(block value:bytes value:i)).
    check value:(job accept:(block value:bytes value:i)) not ].
check value:(job status at:'phase') = 'transcribing'.
fake := [:blob :active|
    check value:active value.
    check value:(Rewire relay validateVoice:(blob at:#bytes)) = 60000.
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
check value:(job status at:'status') = 'expired'.
check value:(job instVarNamed:'bytes') isNil.
check value:count = 2.
'PASS 60s WAV, ordered blocks, transcript, empty scene, busy, cancellation, invalid audio, expiry'
