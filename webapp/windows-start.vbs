' Starts Fleet Updater without a terminal window. The shortcuts made by webapp\install.js point here.
Dim shell, fso, folder, node, errorFile, code
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
folder = fso.GetParentFolderName(WScript.ScriptFullName)
errorFile = fso.GetParentFolderName(fso.GetParentFolderName(folder)) & "\error.txt"
node = "node.exe"
If fso.FileExists(folder & "\node-path") Then node = Trim(fso.OpenTextFile(folder & "\node-path").ReadLine)
shell.Environment("PROCESS")("FLEET_APP") = "1"
If fso.FileExists(errorFile) Then fso.DeleteFile errorFile
On Error Resume Next
code = shell.Run("""" & node & """ """ & folder & "\server.js""", 0, True)
If Err.Number <> 0 Then
  MsgBox "Fleet Updater needs Node.js 22 or newer and cannot find it. Install it from https://nodejs.org, then run the Fleet Updater installer again.", 48, "Fleet Updater"
ElseIf code <> 0 And fso.FileExists(errorFile) Then
  MsgBox fso.OpenTextFile(errorFile).ReadAll, 48, "Fleet Updater"
End If
