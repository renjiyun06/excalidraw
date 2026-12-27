"In-memory exercise of the queue and both chat entry points. No agent, socket, or registered session."
| relay clock node record session jobs check complete chat packet parts original revision makeCall call local |
relay := RwRelay basicNew.
relay instVarNamed: 'nodes' put: Dictionary new;
    instVarNamed: 'routes' put: Dictionary new;
    afterRestart.
jobs := relay instVarNamed: 'jobs'.
node := Object new.
record := { #node -> node. #ready -> true. #nodeId -> 'fixture'.
    #last -> Time millisecondClockValue. #name -> 'fixture'.
    #binding -> 'local'. #source -> '桌面对话' } asDictionary.
(relay instVarNamed: 'online') at: 'fixture' put: record.
session := RwSession identifiedBy: 'fixture'.
session initializeNode: node key: 'fixture'; bindThread: 'fixture-thread'.
check := [ :ok :label | ok ifFalse: [self error: label] ].
makeCall := [ :target |
    | item |
    item := RwInvocation for: target prompt: 'program'.
    item attach: (Message selector: #programExample: arguments: {7}) from: thisContext async: true.
    relay submit: item ].
complete := [ :item :result |
    clock := Time millisecondClockValue.
    [ item caller isNil and: [ item isDone not and: [(Time millisecondsSince: clock) < 2000] ] ]
        whileTrue: [ (Delay forMilliseconds: 5) wait ].
    relay sessionCritical: [
        check value: item caller notNil value: 'Missing caller'.
        check value: (relay takeFor: 'fixture') notNil value: 'Could not take job'.
        item transition: #running.
        check value: (item return: result) value: 'Did not accept result'.
        check value: item answer = result value: 'Lost result'.
        jobs removeFirst ] ].
chat := [ :data :expectedCount |
    | item |
    relay sessionCritical: [
        check value: (relay sendMain: data session: session record: record) isNil value: 'Chat rejected'.
        check value: (relay sendMain: data session: session record: record) isNil value: 'Duplicate rejected'.
        check value: jobs size = 1 value: 'Duplicate was queued'.
        item := jobs first at: #call.
        check value: session lastCall == item value: 'Wrong latest call'.
        check value: session turns size = expectedCount value: 'Wrong transcript length'.
        check value: session isPending value: 'Missing pending chat'.
        check value: (session hasRequest: (data at: 'request')) value: 'Missing request ID' ].
    complete value: item value: 'ok'.
    check value: (session displayTurns last at: 'answer') = 'ok' value: 'Missing chat answer'.
    check value: session isPending not value: 'Chat did not finish' ].
[
    packet := { 'binding' -> 'local'. 'request' -> 'test-plain-00001'. 'text' -> 'hello' } asDictionary.
    chat value: packet value: 1.
    original := session displayTurns.
    revision := session revision.
    call := makeCall value: session.
    check value: call == session lastCall value: 'Missing program call'.
    check value: (relay isIdleFor: session) not value: 'Missing busy status'.
    check value: session isPending not value: 'Program became a pending chat'.
    check value: (call envelope at: 'thread') = 'fixture-thread' value: 'Wrong thread'.
    complete value: call value: 42.
    check value: (relay isIdleFor: session) value: 'Not idle'.
    call := makeCall value: session.
    call cancel.
    relay expire.
    check value: (call isDone and: [jobs isEmpty]) value: 'Cancel failed'.
    call := makeCall value: session.
    call fail: 'fixture failure'.
    relay expire.
    check value: (jobs isEmpty and: [call isSuccessful not]) value: 'Failure did not clear'.
    check value: (original = session displayTurns and: [session revision = revision])
        value: 'Program changed chat history'.
    parts := { { 'kind' -> 'text'. 'text' -> 'with file' } asDictionary.
        { 'kind' -> 'file'. 'data' -> #[97 98]. 'name' -> 'sample.txt' } asDictionary }.
    packet := { 'binding' -> 'local'. 'request' -> 'test-mixed-00002'. 'text' -> 'with file'.
        'parts' -> parts } asDictionary.
    chat value: packet value: 2.
    check value: (session displayTurns last at: 'parts') size = 2 value: 'Missing attachment'.
    check value: (session displayTurns first = original first) value: 'Existing row changed'.
    local := RwSession identifiedBy: 'local-fixture'.
    (relay instVarNamed: 'routes') at: local id put: 'fixture'.
    call := makeCall value: local.
    complete value: call value: 19.
    check value: (local lastCall == call and: [local turns isEmpty]) value: 'Local program wrote a chat row'.
    'OK: plain chat, mixed chat, deduplication, program results, busy, cancel, error, local route'
] ensure: [
    relay sessionCritical: [jobs do: [:j | | pending |
        pending := j at: #call.
        pending isDone ifFalse: [pending fail: 'Fixture cleanup'] ] ] ]
