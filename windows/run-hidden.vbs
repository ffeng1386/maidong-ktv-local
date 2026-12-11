' 隱藏執行一段命令列（不跳 console 視窗、不等待）
' 命令列由 server.js 用環境變數 MAIDONG_RUN 傳入（避免引號/空白被拆分）
' 用法: wscript //nologo run-hidden.vbs
cmd = CreateObject("WScript.Shell").Environment("Process")("MAIDONG_RUN")
If cmd = "" Then WScript.Quit 1
On Error Resume Next
CreateObject("WScript.Shell").Run cmd, 0, False
