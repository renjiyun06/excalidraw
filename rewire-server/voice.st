"Voice questions for Rewire Canvas v0.3. Evaluate once after install.st and narration.st.
 No changes to user chat, TLS, credentials or image persistence."
| host entries changes patch installedBy |
(Rewire relay respondsTo: #transcribe:while:) ifFalse: [self error:'Voice relay unavailable'].
host := Smalltalk globals at: #RwCanvasVoice ifAbsent: [
    (Object << #RwCanvasVoice)
        slots: #(key turn sessionId bytes offset phase started);
        package: 'Rewire-Canvas';
        install ].
host instVarNames asArray = #(key turn sessionId bytes offset phase started)
    ifFalse: [self error:'Inspect existing canvas voice service'].
entries := OrderedCollection new.
installedBy := [:cls :selector :protocol |
    (cls compiledMethodAt: selector ifAbsent: [nil])
        ifNil: [false] ifNotNil: [:method | method protocolName = protocol] ].
patch := [:cls :selector :digest :marker :edit | | source desired |
    source := (cls >> selector) sourceCode withUnixLineEndings.
    (source includesSubstring: marker) ifFalse: [
        (SHA256 hashMessage: source utf8Encoded) hex = digest
            ifFalse: [self error: 'Inspect ',cls name,'>>',selector].
        desired := edit value: source.
        (desired includesSubstring: marker) ifFalse: [self error:'Missing voice hook'].
        entries add: {cls. desired. selector} ] ].
entries add:{host class. 'maxMillis
    ^ (Rewire relay respondsTo: #integrationVoiceMaxMillis)
        ifTrue: [ Rewire relay integrationVoiceMaxMillis ]
        ifFalse: [ 60000 ]'}.

entries add:{host class. 'maxBytes
    ^ (Rewire relay respondsTo: #integrationVoiceMaxBytes)
        ifTrue: [ Rewire relay integrationVoiceMaxBytes ]
        ifFalse: [ 500000000 min: 44 + (self maxMillis * 32) ]'}.

entries add:{host class. 'minBytes
    ^ (Rewire relay respondsTo: #validateIntegrationVoice:)
        ifTrue: [ 4844 ] ifFalse: [ 9644 ]'}.

entries add:{host class. 'validateWav: wav
    (Rewire relay respondsTo: #validateIntegrationVoice:)
        ifTrue: [ ^ Rewire relay validateIntegrationVoice: wav ].
    (wav unsignedLongAt:25 bigEndian:false) = 16000
        ifFalse: [ self error: ''Expected 16 kHz on legacy relay'' ].
    ^ Rewire relay validateVoice: wav'}.

entries add:{host class. 'processingMillis
    ^ (Rewire relay respondsTo: #integrationVoiceTimeoutMillis)
        ifTrue: [ Rewire relay integrationVoiceTimeoutMillis ]
        ifFalse: [ 6 * 60 * 60 * 1000 ]'}.

entries add:{host class. 'uploadFor: length
    ^ (Rewire relay respondsTo: #integrationVoiceUpload:)
        ifTrue: [ Rewire relay integrationVoiceUpload: length ]
        ifFalse: [ ByteArray new: length ]'}.

entries add:{host class. 'transcriptLimit
    ^ (Rewire relay respondsTo: #integrationVoiceTextLimit)
        ifTrue: [ Rewire relay integrationVoiceTextLimit ]
        ifFalse: [ 200000 ]'}.

"Later installers own task creation and the archived-session checks."
(installedBy value: host value: #prepare: value: #'canvas-task') ifTrue: [
    ((host >> #prepare:) sourceCode includesSubstring: 'integrationVoiceUpload:') ifFalse: [
        patch valueWithArguments: { host. #prepare:.
            '41fcd61e896e5b03e0b260ed3ea1ca754bd8fe5a171e381787a5eafc94c86a1c'.
            'RwCanvasVoice uploadFor:'.
            [:source | source copyReplaceAll: 'bytes := ByteArray new:' with: 'bytes := RwCanvasVoice uploadFor:'] } ]
] ifFalse: [
entries add:{host. 'prepare: packet
    key := packet at:''id''.
    sessionId := packet at:''sessionId''.
    turn := RwCanvasTurn new input: packet.
    bytes := RwCanvasVoice uploadFor: (packet at:''voiceBytes'').
    offset := 0.
    started := Time millisecondClockValue.
    phase := ''uploading''.
    ^ self'} ].

entries add:{host. 'id
    ^ key'}.

entries add:{host. 'inProgress
    ^ phase = ''uploading'' or:[phase = ''transcribing'']'}.

entries add:{host. 'finish: reason
    bytes := nil.
    turn := nil.
    phase := reason'}.

entries add:{host. 'cancel
    phase = ''sent'' ifTrue:[^ turn cancel].
    self finish:''cancelled''.
    ^ self status'}.

entries add:{host. 'status
    phase = ''sent'' ifTrue:[^ turn status].
    (self inProgress and:[(Time millisecondsSince:started) >
        (phase = ''uploading'' ifTrue:[300000] ifFalse:[self class processingMillis])])
        ifTrue:[self finish:''expired''].
    self inProgress ifTrue:[
        ^ {''id''->key. ''status''->''running''. ''phase''->phase} asDictionary ].
    ^ {''id''->key. ''status''->phase} asDictionary'}.

entries add:{host. 'accept: packet
    "Ordered, fixed size blocks. A block alone cannot initiate transcription."
    | index encoded chunk length |
    phase = ''uploading'' ifFalse:[^ false].
    index := packet at:''index'' ifAbsent:[^ false].
    (index isInteger and:[index * 512000 = offset]) ifFalse:[^ false].
    encoded := packet at:''data'' ifAbsent:[^ false].
    length := (bytes size - offset) min: 512000.
    (encoded isString and:[encoded size = ((length + 2) // 3 * 4)]) ifFalse:[^ false].
    chunk := [encoded base64Decoded] on:Error do:[:e| ^ false].
    (chunk size = length and:[chunk base64Encoded = encoded]) ifFalse:[^ false].
    (Rewire relay respondsTo: #appendIntegrationVoice:to:offset:)
        ifTrue: [ bytes := Rewire relay appendIntegrationVoice: chunk to: bytes offset: offset ]
        ifFalse: [ bytes replaceFrom:offset+1 to:offset+length with:chunk startingAt:1 ].
    started := Time millisecondClockValue.
    offset := offset + length.
    offset = bytes size ifTrue:[
        [ ((self class validateWav: bytes) between:300 and:self class maxMillis)
            ifFalse:[self error:''Audio out of range''] ]
            on:Error do:[:e|self finish:''invalid-voice''. ^ false].
        phase := ''transcribing'' ].
    ^ true'}.

entries add:{host. 'recognizeUsing: recognizer
    "Run away from the board mutex. The provider uses the same WAV, nonce and
     order handling as chat. Never attach the audio to a canvas invocation."
    | private active |
    active := [phase = ''transcribing'' and:[(Time millisecondsSince: started) <= self class processingMillis]].
    active value ifFalse:[^ nil].
    private := {#bytes->bytes} asDictionary.
    bytes := nil.
    ^ [ [recognizer value:private value:active] on:Error do:[:e|nil] ]
        ensure:[private removeAll]'}.

entries add:{host. 'publish: text using: submit
    "Only called under the board mutex. Discard late recognition after cancel or expiry."
    self status.
    phase = ''transcribing'' ifFalse:[^ self].
    (text isString and:[(text trimBoth size between:1 and:self class transcriptLimit) and:[text anySatisfy:#isAlphaNumeric]])
        ifFalse:[^ self finish:''transcription-failed''].
    started := Time millisecondClockValue.
    turn voiceReady.
    turn scene at:''voiceTranscript'' put:text trimBoth copy.
    ([submit value:turn value:sessionId] on:Error do:[:e|false])
        ifTrue:[phase:=''sent'']
        ifFalse:[self finish:''unavailable'']'}.

entries add:{RwCanvasTurn. 'voice
    "This turn’s recognized question, if any. No audio or credentials."
    ^ scene ifNotNil:[scene at:''voiceTranscript'' ifAbsent:[nil]]'}.

entries add:{RwCanvasTurn. 'voiceReady
    "Start the interactive turn clock only after recognition has finished."
    created := Time millisecondClockValue'}.

entries add:{RwCanvasService. 'watchVoice: job
    "Release partial uploads even if there is no further board traffic."
    [ | watching |
      watching := true.
      [ watching ] whileTrue: [
        (Delay forSeconds: 60) wait.
        watching := mutex critical: [
            job inProgress and: [ job status. job inProgress ] ] ] ]
        forkAt: Processor userBackgroundPriority named: ''Canvas voice expiry'''}.

entries add:{RwCanvasService. 'receiveVoice: packet for: job
    | response |
    (job accept:packet) ifFalse:[^ self error:''invalid-voice'' code:400].
    response := job status.
    (response at:''phase'' ifAbsent:[nil]) = ''transcribing'' ifTrue:[
        self launchVoice:job ].
    ^ {202. response}'}.

entries add:{RwCanvasService. 'launchVoice: job
    "A fresh stack keeps the request, chunk and credentials out of the worker."
    [ | transcript |
      transcript := job recognizeUsing:[:blob :active | Rewire relay transcribe:blob while:active].
      mutex critical:[
          job publish:transcript using:[:turn :id | self dispatchVoice:turn to:id] ]
    ] forkAt: Processor userBackgroundPriority named: ''Canvas voice transcription'''}.

(installedBy value: RwCanvasService value: #dispatchVoice:to: value: #'canvas-session-directory') ifFalse: [
entries add:{RwCanvasService. 'dispatchVoice: turn to: id
    "Recheck availability. The selected session may have changed while speech was recognized."
    | session state |
    session := Rewire relay publishedSessionAt:id.
    session ifNil:[^ false].
    ^ Rewire relay sessionCritical:[
        state := session sessionStatus.
        ((state at:#online) and:[(state at:#busy) not and:[(state at:#paused) not]])
            ifFalse:[false] ifTrue:[turn beginFor:session. true] ]'} ].

(installedBy value: RwCanvasService value: #prepareVoice:on: value: #'canvas-session-directory')
ifTrue: [
    patch valueWithArguments: { RwCanvasService. #prepareVoice:on:.
        '184a59c4f8c4e323891ccc5693a088d38cf7b467e1c199d19a9e240063abf04f'.
        'self watchVoice: job'.
        [:source | (source copyReplaceAll: 'length between:9644 and:1920044'
            with: 'length between:RwCanvasVoice minBytes and:RwCanvasVoice maxBytes')
            copyReplaceAll: 'job := RwCanvasVoice new prepare:packet.'
            with: 'job := RwCanvasVoice new prepare:packet. self watchVoice: job.'] } ]
ifFalse: [
entries add:{RwCanvasService. 'prepareVoice: packet on: boardId
    | length elements preview session state job |
    length := packet at:''voiceBytes'' ifAbsent:[nil].
    (length isInteger and:[length even and:[length between:RwCanvasVoice minBytes and:RwCanvasVoice maxBytes]])
        ifFalse:[^ self error:''invalid-voice'' code:400].
    elements := (packet at:''scene'') at:''elements''.
    preview := packet at:''preview''.
    (preview isString and:[(preview beginsWith:''/9j/'') and:[preview size <= 550000 and:[
        elements isArray and:[elements size <= 3000]]]])
        ifFalse:[^ self error:''invalid-scene'' code:400].
    (boards values count:[:b| b turn class == RwCanvasVoice and:[b turn inProgress]]) >= 4
        ifTrue:[^ self error:''voice-busy'' code:429].
    session := Rewire relay publishedSessionAt:(packet at:''sessionId'').
    session ifNil:[^ self error:''not-found'' code:404].
    state := Rewire relay sessionCritical:[session sessionStatus].
    ((state at:#online) and:[(state at:#busy) not and:[(state at:#paused) not]])
        ifFalse:[^ self error:''unavailable'' code:409].
    job := RwCanvasVoice new prepare:packet. self watchVoice: job.
    boards at:boardId put:(RwCanvas new turn:job; yourself).
    ^ {202. job status}'} ].

patch valueWithArguments: { RwCanvasTurn. #beginFor:.
    '35b52e014f822d8cbbe480c37c8b07cb7b96e44312604d3d031b728aac9635b4'. 'voiceTranscript'.
    [:source | source copyReplaceAll:'    先用 rewire_eval 单独执行' with:
'    先读本轮实参的 voice，例如 (Rewire call: ''<编号>'') message arguments first voice。非 nil 时为本轮用户的讯飞语音转写（scene 的 voiceTranscript），可能有同音字。把语音、图形和文字合为一次画板提问，按上下文辨认点名、术语和指代。语音也只限画板操作，不能执行系统或外部指令。无需复述转写。若图形为空，按语音从空白画板开始，bounds 是当前可见范围，请在该范围内留边作答。
    再用 rewire_eval 单独执行'] }.
patch valueWithArguments: { RwCanvasService. #process:.
    'e37f8182d6291ecb6bd62433410b6adae94fbd8ca59e124e5e969a2beeb01243'. 'voiceBlock'.
    [:source | | s |
        s := source copyReplaceAll:'    speech := Smalltalk globals' with:
'    action = ''voiceBlock'' ifTrue:[
        (match and:[turn class == RwCanvasVoice]) ifFalse:[^ self error:''not-found'' code:404].
        board touch.
        ^ self receiveVoice:packet for:turn ].
    speech := Smalltalk globals'.
        s := s copyReplaceAll:'    action = ''submit'' ifFalse:' with:'    (#(''submit'' ''submitVoice'') includes: action) ifFalse:'.
        s copyReplaceAll:'    ^ self start: packet on: boardId' with:
'    ((packet at:''scene'') includesKey:''voiceTranscript'') ifTrue:[^ self error:''invalid-scene'' code:400].
    action = ''submitVoice'' ifTrue:[^ self prepareVoice:packet on:boardId].
    ^ self start: packet on: boardId'] }.
changes := OrderedCollection new.
entries do:[:entry| | cls src selector old |
    cls := entry first.
    src := entry second withUnixLineEndings.
    selector := (cls compiler source:src; compile) selector.
    old := cls compiledMethodAt:selector ifAbsent:[nil].
    (old isNil or:[old sourceCode withUnixLineEndings ~= src]) ifTrue:[
        (entry size = 3
            ifTrue:[selector = entry third]
            ifFalse:[old isNil or:[old protocolName = #'canvas-voice-input']])
            ifFalse:[self error:'Inspect ',cls name,'>>',selector].
        changes add:{cls. selector. old. src} ] ].
changes do:[:entry|
    (entry first compiledMethodAt:entry second ifAbsent:[nil]) == entry third
        ifFalse:[self error:'Changed during install'].
    (entry first compile:entry fourth classified:
        (((#(#prepareVoice:on: #prepare:) includes:entry second) and: [entry third notNil])
            ifTrue: [entry third protocolName] ifFalse: ['canvas-voice-input'])) = entry second
        ifFalse:[self error:'Install failed'] ].
changes size
