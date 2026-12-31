-- The Mac app around webapp/server.js: starts it, and shows its page in this app's own window.
-- Built on this computer by webapp/install.js.
use AppleScript version "2.7"
use framework "Foundation"
use framework "AppKit"
use framework "WebKit"
use scripting additions

property serverPid : ""
property win : missing value
property web : missing value
property awake : missing value

on starter(what)
	set script_ to POSIX path of (path to me) & "Contents/Resources/start.sh"
	return do shell script "/bin/sh " & quoted form of script_ & " " & what
end starter

on complain(message)
	activate
	display dialog message with title "Fleet Updater" buttons {"OK"} default button "OK" with icon caution
end complain

on begin()
	try
		-- Two lines: the program's process id and its private address.
		set answer to paragraphs of starter("start")
		set serverPid to item 1 of answer
		showPage(item 2 of answer)
	on error message
		set serverPid to ""
		complain(message)
		quit
	end try
end begin

on showPage(address)
	if win is missing value then
		set area to current application's NSMakeRect(0, 0, 1200, 860)
		set win to current application's NSWindow's alloc()'s initWithContentRect:area styleMask:15 backing:2 defer:false
		win's setReleasedWhenClosed:false
		win's setTitle:"Fleet Updater"
		win's setContentMinSize:(current application's NSMakeSize(720, 480))
		set config to current application's WKWebViewConfiguration's alloc()'s init()
		-- The page follows running updates, so it must keep going while the window is hidden.
		set awake to current application's NSProcessInfo's |processInfo|()'s beginActivityWithOptions:15728639 |reason|:"Following printers"
		try
			config's |preferences|()'s setInactiveSchedulingPolicy:2
		end try
		set web to current application's WKWebView's alloc()'s initWithFrame:area configuration:config
		win's setContentView:web
		win's |center|()
		win's setFrameAutosaveName:"main"
	end if
	set target to current application's NSURL's URLWithString:address
	web's loadRequest:(current application's NSURLRequest's requestWithURL:target)
	toFront()
end showPage

on toFront()
	if win is missing value then return
	win's makeKeyAndOrderFront:(missing value)
	current application's NSApp's activateIgnoringOtherApps:true
end toFront

on alive()
	if serverPid is "" then return false
	return (starter("alive " & serverPid)) is "yes"
end alive

on run
	begin()
end run

-- The icon was clicked while the app is running.
on reopen
	if alive() then
		toFront()
	else
		begin()
	end if
end reopen

-- Follows the program, so that Quit on the page also closes this app.
on idle
	if serverPid is not "" and not alive() then
		set serverPid to ""
		set message to starter("error")
		if message is not "" then complain(message)
		quit
	end if
	return 2
end idle

on quit
	if serverPid is not "" then
		try
			starter("stop " & serverPid)
		end try
		set serverPid to ""
	end if
	continue quit
end quit
