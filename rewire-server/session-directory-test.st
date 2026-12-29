"A private, unregistered node. No live sessions are changed or invoked."
| node sessions add project sub first second hidden main outline rows labels service |
node := RwNode new.
sessions := Dictionary new.
node instVarNamed: 'machine' put: UUID new asString;
    instVarNamed: 'guard' put: Mutex new;
    instVarNamed: 'sessions' put: sessions.
add := [ :key | | session |
    session := (RwSession identifiedBy: (node identifierFor: key))
        initializeNode: node key: key; yourself.
    sessions at: key put: session.
    session id asString ].
main := add value: 'main'.
first := add value: 'alpha'.
second := add value: 'beta'.
hidden := add value: 'hidden'.
(sessions at: 'hidden') setArchivedUnderLock: true.
project := (node addProject: 'Board' icon: 'box' path: 'PRIVATE_DIRECTORY') at: 'id'.
sub := { 'id' -> 'sub'. 'name' -> 'Drafts'. 'parent' -> project } asDictionary.
node replaceFolders: { sub } members: {
    first -> project. second -> 'sub'. hidden -> project } asDictionary.
node orderChildren: { hidden. first. 'sub' } in: project.
outline := node sessionOutline.
service := RwCanvasService new.
rows := service sessionRowsFor: node.
(rows collect: [ :row | row at: 'id' ]) = { main. first. second }
    ifFalse: [ self error: 'Root, hand ordering or archive filter failed' ].
labels := rows collect: [ :row | (row at: 'trail') collect: [ :branch | branch at: 'name' ] ].
labels = #(#() #('Board') #('Board' 'Drafts'))
    ifFalse: [ self error: 'Unexpected ancestry' ].
((rows last at: 'trail') first at: 'project') ifFalse: [ self error: 'Project not tagged' ].
((rows last at: 'trail') last at: 'project') ifTrue: [ self error: 'Folder tagged as project' ].
{ 'PRIVATE_DIRECTORY'. 'binding'. 'archivedAt'. 'pinBinding' } do: [ :field |
    ((STONJSON toString: rows) includesSubstring: field) ifTrue: [ self error: 'Private field' ] ].
node sessionOutline == outline ifFalse: [ self error: 'Outline modified' ].
(sessions at: 'hidden') setArchivedUnderLock: false.
((service sessionRowsFor: node) collect: [ :s | s at: 'id' ]) = { main. hidden. first. second }
    ifFalse: [ self error: 'Restored session lost its place' ].
true
