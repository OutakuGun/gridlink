using System;
using System.IO;
using System.Text;
using System.Net;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Threading;
using System.Windows.Forms;

// GridLink.exe：启动后台服务（隐藏窗口），再用 Chrome / Edge 的应用窗口打开页面。
// 已经在运行时只打开窗口。数据（config.json、known_hosts.json、logs）放在安装目录。
internal static class GridLink {
    const string Url="http://127.0.0.1:3200";
    static string Root { get { return AppDomain.CurrentDomain.BaseDirectory; } }
    static string StatePath { get { return Path.Combine(Root,"service.lock"); } }
    static void Alert(string message) { MessageBox.Show(message,"GRIDLINK",MessageBoxButtons.OK,MessageBoxIcon.Warning); }
    static bool IsRunning(){
        try {
            var request=(HttpWebRequest)WebRequest.Create(Url+"/healthz");
            request.Timeout=650; request.ReadWriteTimeout=650;
            using(var response=(HttpWebResponse)request.GetResponse())
            using(var stream=new StreamReader(response.GetResponseStream()))
                return response.StatusCode==HttpStatusCode.OK && stream.ReadToEnd().StartsWith("GridLink");
        } catch { return false; }
    }
    static string FindBrowser(){
        string[] bases={Environment.GetEnvironmentVariable("ProgramFiles"),Environment.GetEnvironmentVariable("ProgramFiles(x86)"),Environment.GetEnvironmentVariable("LOCALAPPDATA")};
        string[] rel={@"Google\Chrome\Application\chrome.exe",@"Microsoft\Edge\Application\msedge.exe"};
        foreach(var r in rel)foreach(var b in bases){if(string.IsNullOrEmpty(b))continue;var p=Path.Combine(b,r);if(File.Exists(p))return p;}
        return null;
    }
    static void OpenBrowser(){
        var exe=FindBrowser();
        if(exe!=null){
            try{
                var profile=Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA")??Root,"GridLink","browser");
                var app=new ProcessStartInfo(exe);
                app.Arguments="--app="+Url+" --start-maximized --no-first-run --user-data-dir=\""+profile+"\"";
                app.UseShellExecute=false;
                Process.Start(app);return;
            }catch{}
        }
        var info=new ProcessStartInfo(Url);
        info.UseShellExecute=true;
        Process.Start(info);
    }
    static string NewToken(){
        byte[] data=new byte[32];
        using(var gen=new RNGCryptoServiceProvider()){gen.GetBytes(data);}
        return BitConverter.ToString(data).Replace("-","").ToLowerInvariant();
    }
    [STAThread] static void Main(){
        try {
            if(IsRunning()){OpenBrowser();return;}
            var node=Path.Combine(Root,"runtime","node.exe");
            var script=Path.Combine(Root,"app","server.js");
            if(!File.Exists(node)||!File.Exists(script)){
                Alert("程序文件不完整，请重新安装 GRIDLINK。");return;
            }
            try { if(File.Exists(StatePath))File.Delete(StatePath); } catch {}
            var token=NewToken();
            var info=new ProcessStartInfo(node);
            info.Arguments="\""+script+"\"";
            info.WorkingDirectory=Path.Combine(Root,"app");
            info.UseShellExecute=false;
            info.CreateNoWindow=true;
            info.WindowStyle=ProcessWindowStyle.Hidden;
            info.EnvironmentVariables["GRIDLINK_HOME"]=Root.TrimEnd('\\');
            info.EnvironmentVariables["GRIDLINK_LAUNCHED"]="1";
            info.EnvironmentVariables["GRIDLINK_EXIT_TOKEN"]=token;
            using(var child=Process.Start(info)){
                if(child==null){Alert("无法启动后台服务。");return;}
                bool ok=false;
                for(int i=0;i<100;i++){
                    if(IsRunning()){ok=true;break;}
                    if(child.HasExited)break;
                    Thread.Sleep(200);
                }
                if(!ok){
                    Alert("后台服务没有启动成功。请确认 3200 端口没有被其他程序占用。\n错误日志："+Path.Combine(Root,"logs","server.log"));
                    return;
                }
                File.WriteAllLines(StatePath,new string[]{child.Id.ToString(),token},Encoding.UTF8);
                OpenBrowser();
            }
        } catch(Exception e){Alert("启动失败："+e.Message);}
    }
}
