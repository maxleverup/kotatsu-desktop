; installer/KotatsuDesktop.iss — Inno Setup 6 / Windows x64 installer

#ifndef MyAppVersion
  #define MyAppVersion "0.67.0"
#endif

#ifndef OutputName
  #define OutputName "KotatsuDesktop-Setup-v67"
#endif

[Setup]
AppId={{7B6E8D32-9C41-4F7A-9B3E-2D48E8B5F4A1}
AppName=Kotatsu Desktop
AppVersion={#MyAppVersion}
AppVerName=Kotatsu Desktop {#MyAppVersion}
AppPublisher=Kotatsu Desktop
DefaultDirName={autopf}\Kotatsu Desktop
DefaultGroupName=Kotatsu Desktop
DisableProgramGroupPage=yes
#if VER >= 0x06030000
  ArchitecturesAllowed=x64compatible
  ArchitecturesInstallIn64BitMode=x64compatible
#else
  ArchitecturesAllowed=x64
  ArchitecturesInstallIn64BitMode=x64
#endif
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir=..
OutputBaseFilename={#OutputName}
SetupIconFile=..\src-tauri\icons\icon.ico
UninstallDisplayIcon={app}\KotatsuDesktop.exe
UninstallDisplayName=Kotatsu Desktop
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "japanese"; MessagesFile: "compiler:Languages\Japanese.isl"
#if FileExists(AddBackslash(CompilerPath) + "Languages\Korean.isl")
Name: "korean"; MessagesFile: "compiler:Languages\Korean.isl"
#endif

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "startmenuicon"; Description: "Create a Start Menu shortcut"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
Type: filesandordirs; Name: "{app}\runtime\jre"

[Files]
Source: "..\KotatsuDesktop-Portable\KotatsuDesktop.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\KotatsuDesktop-Portable\runtime\kotatsu-parser-bridge.jar"; DestDir: "{app}\runtime"; Flags: ignoreversion
Source: "..\KotatsuDesktop-Portable\runtime\jre\*"; DestDir: "{app}\runtime\jre"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Kotatsu Desktop"; Filename: "{app}\KotatsuDesktop.exe"; WorkingDir: "{app}"; IconFilename: "{app}\KotatsuDesktop.exe"; Tasks: startmenuicon
Name: "{autodesktop}\Kotatsu Desktop"; Filename: "{app}\KotatsuDesktop.exe"; WorkingDir: "{app}"; IconFilename: "{app}\KotatsuDesktop.exe"; Tasks: desktopicon

[Run]
Filename: "{tmp}\MicrosoftEdgeWebview2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "Installing Microsoft Edge WebView2 Runtime..."; Check: ShouldInstallWebView2; Flags: waituntilterminated
Filename: "{app}\KotatsuDesktop.exe"; Description: "{cm:LaunchProgram,Kotatsu Desktop}"; Flags: nowait postinstall skipifsilent

[Code]
var
  DownloadPage: TDownloadWizardPage;
  WebView2Downloaded: Boolean;

function HasValidWebView2Version(RootKey: Integer; const SubKey: String): Boolean;
var
  Ver: String;
begin
  Result := RegQueryStringValue(RootKey, SubKey, 'pv', Ver) and (Trim(Ver) <> '') and (Trim(Ver) <> '0.0.0.0');
end;

function IsWebView2Installed(): Boolean;
var
  ClientKey: String;
  WowKey: String;
begin
  ClientKey := 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  WowKey := 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  Result :=
    HasValidWebView2Version(HKCU32, ClientKey) or
    HasValidWebView2Version(HKLM32, ClientKey) or
    HasValidWebView2Version(HKLM32, WowKey);
  if (not Result) and IsWin64 then
  begin
    Result :=
      HasValidWebView2Version(HKCU64, ClientKey) or
      HasValidWebView2Version(HKLM64, ClientKey) or
      HasValidWebView2Version(HKLM64, WowKey);
  end;
end;

function OnDownloadProgress(const Url, FileName: String; const Progress, ProgressMax: Int64): Boolean;
begin
  Result := True;
end;

procedure InitializeWizard();
begin
  WebView2Downloaded := False;
  DownloadPage := CreateDownloadPage(SetupMessage(msgWizardPreparing), SetupMessage(msgPreparingDesc), @OnDownloadProgress);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = wpReady) and (not IsWebView2Installed()) then
  begin
    WebView2Downloaded := False;
    DownloadPage.Clear;
    DownloadPage.Add('https://go.microsoft.com/fwlink/p/?LinkId=2124703', 'MicrosoftEdgeWebview2Setup.exe', '');
    DownloadPage.Show;
    try
      try
        DownloadPage.Download;
        WebView2Downloaded := FileExists(ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe'));
      except
        if DownloadPage.AbortedByUser then
        begin
          Result := False;
        end
        else
        begin
          if not WizardSilent then
            SuppressibleMsgBox(
              'Could not download Microsoft Edge WebView2 Runtime automatically.' + #13#10 +
              'Installation will continue, and you can install WebView2 Runtime from Microsoft later if needed.',
              mbInformation, MB_OK, IDOK
            );
        end;
      end;
    finally
      DownloadPage.Hide;
    end;
  end;
end;

function ShouldInstallWebView2(): Boolean;
begin
  Result := WebView2Downloaded and FileExists(ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe'));
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  RoamingDir: String;
  LocalDir: String;
begin
  if (CurUninstallStep = usPostUninstall) and (not UninstallSilent) then
  begin
    RoamingDir := ExpandConstant('{userappdata}\app.kotatsu.desktop');
    LocalDir := ExpandConstant('{localappdata}\app.kotatsu.desktop');
    if DirExists(RoamingDir) or DirExists(LocalDir) then
    begin
      if SuppressibleMsgBox(
        'Do you also want to remove your saved Kotatsu Desktop library, history, bookmarks, and settings?',
        mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO
      ) = IDYES then
      begin
        if DirExists(RoamingDir) then DelTree(RoamingDir, True, True, True);
        if DirExists(LocalDir) then DelTree(LocalDir, True, True, True);
      end;
    end;
  end;
end;
