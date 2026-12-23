; The Windows installer. .github/workflows/release.yml builds it from the files of Tanqih.zip:
;   iscc /DVersion=0.7.0 /DSource=<folder with the unpacked files> installer\windows.iss
; For one user and without administrator rights: the program writes in its own folder when it updates itself.
[Setup]
AppId={{6C0F6B57-3C0B-4C0E-9C39-7E1D5B0A7A51}
AppName=تنقيح
AppVersion={#Version}
AppVerName=تنقيح
AppPublisher=Tanqih
AppPublisherURL=https://hamza-nahhas.github.io/tanqih/
DefaultDirName={localappdata}\Programs\Tanqih
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
MinVersion=10.0
OutputBaseFilename=Tanqih-Setup
SetupIconFile={#Source}\tanqih\ui\icon.ico
UninstallDisplayIcon={app}\tanqih\ui\icon.ico
WizardStyle=modern
Compression=lzma2
SolidCompression=yes

[Languages]
Name: "ar"; MessagesFile: "compiler:Languages\Arabic.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
ar.Start=شغّل تنقيح الآن (التشغيل الأول ينزّل ما يحتاجه في بضع دقائق)
en.Start=Start Tanqih now (the first start downloads what it needs, a few minutes)

[Files]
Source: "{#Source}\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{autodesktop}\تنقيح"; Filename: "{app}\start-windows.bat"; WorkingDir: "{app}"; IconFilename: "{app}\tanqih\ui\icon.ico"
Name: "{autoprograms}\تنقيح"; Filename: "{app}\start-windows.bat"; WorkingDir: "{app}"; IconFilename: "{app}\tanqih\ui\icon.ico"

[Run]
Filename: "{app}\start-windows.bat"; WorkingDir: "{app}"; Description: "{cm:Start}"; Flags: postinstall shellexec nowait skipifsilent

[UninstallDelete]
; what the program added to its own folder; the recordings and the work on them are elsewhere
Type: filesandordirs; Name: "{app}\.venv"
Type: filesandordirs; Name: "{app}\.update"
Type: filesandordirs; Name: "{app}\tanqih"
