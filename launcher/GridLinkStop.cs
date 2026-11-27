using System;
using System.IO;
using System.Text;
using System.Net;
using System.Windows.Forms;

// GridLinkStop.exe：用启动时生成的一次性口令通知后台服务退出（别的程序无法冒充）。
internal static class GridLinkStop {
    [STAThread] static void Main(string[] args){
        string lockFile=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"service.lock");
        bool silent=args.Length>0 && args[0]=="/silent";
        try {
            if(!File.Exists(lockFile)){ if(!silent)MessageBox.Show("GRIDLINK 没有在运行。","GRIDLINK"); return; }
            string[] lines=File.ReadAllLines(lockFile,Encoding.UTF8);
            if(lines.Length<2)return;
            var request=(HttpWebRequest)WebRequest.Create("http://127.0.0.1:3200/internal/shutdown");
            request.Method="POST";request.Timeout=2500;
            request.Headers.Add("X-GridLink-Exit-Token",lines[1].Trim());
            request.ContentLength=0;
            using(var response=request.GetResponse()){}
        } catch(Exception e) {
            if(!silent)MessageBox.Show("退出时出现问题："+e.Message,"GRIDLINK");
        } finally {
            try{File.Delete(lockFile);}catch{}
        }
    }
}
