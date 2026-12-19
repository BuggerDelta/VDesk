; V书桌 VDesk 安装器补丁（D26）
; 有用户把 %TEMP% 改到已被删除的目录 / 换到不存在的盘符，安装器解压 app-64.7z 时会报
; 「临时目录不存在 / 无法创建临时文件」。customInit 在模板的 InitPluginsDir 之前执行，
; 这里先把 $TEMP 目录尽力建出来；建不出来时 NSIS 会退回系统的 GetTempPath 兜底目录。
!macro customInit
  IfFileExists "$TEMP\*.*" vdesk_temp_ready 0
  CreateDirectory "$TEMP"
vdesk_temp_ready:
!macroend
