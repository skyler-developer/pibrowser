// Windows transport for the external CLI. Only the main process handles authentication,
// JSON and requests. No secrets are passed on the command line or published by this helper.
using System;
using System.Collections.Concurrent;
using System.ComponentModel;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

static class LocalCliPipe
{
    const uint PIPE_ACCESS_DUPLEX = 3, FILE_FLAG_OVERLAPPED = 0x40000000;
    const uint FILE_FLAG_FIRST_PIPE_INSTANCE = 0x80000, PIPE_REJECT_REMOTE_CLIENTS = 8;
    const int Chunk = 65536;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafePipeHandle CreateNamedPipe(string name, uint openMode, uint pipeMode,
        uint instances, uint outSize, uint inSize, uint timeout, IntPtr security);

    static NamedPipeServerStream Listen(string name, bool first)
    {
        var mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED;
        if (first) mode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
        var handle = CreateNamedPipe(name, mode, PIPE_REJECT_REMOTE_CLIENTS, 255, Chunk, Chunk, 0, IntPtr.Zero);
        if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
        return new NamedPipeServerStream(PipeDirection.InOut, true, false, handle);
    }

    // Private stdio multiplexing: two little-endian int32s (connection, byte count)
    // followed by raw bytes. (0, 0) signals ready, -1 opens a channel and 0 closes it.
    static readonly BinaryWriter Output = new BinaryWriter(Console.OpenStandardOutput());
    static readonly ConcurrentDictionary<int, BlockingCollection<byte[]>> Clients =
        new ConcurrentDictionary<int, BlockingCollection<byte[]>>();

    static void Send(int id, int count, byte[] data = null)
    {
        lock (Output)
        {
            Output.Write(id);
            Output.Write(count);
            if (count > 0) Output.Write(data, 0, count);
            Output.Flush();
        }
    }

    static async Task ReadClient(int id, NamedPipeServerStream pipe, BlockingCollection<byte[]> replies)
    {
        var buffer = new byte[Chunk];
        try
        {
            int size;
            while ((size = await pipe.ReadAsync(buffer, 0, Chunk)) > 0) Send(id, size, buffer);
        }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
        catch (OperationCanceledException) { }
        finally { replies.CompleteAdding(); }
    }

    static void Serve(int id, NamedPipeServerStream pipe, BlockingCollection<byte[]> replies)
    {
        Send(id, -1);
        var reading = ReadClient(id, pipe, replies);
        try
        {
            foreach (var data in replies.GetConsumingEnumerable())
            {
                var write = pipe.WriteAsync(data, 0, data.Length);
                if (Task.WhenAny(write, Task.Delay(15000)).GetAwaiter().GetResult() != write) break;
                write.GetAwaiter().GetResult();
            }
        }
        catch (IOException) { }
        catch (OperationCanceledException) { }
        finally
        {
            BlockingCollection<byte[]> removed;
            Clients.TryRemove(id, out removed);
            pipe.Dispose();
            reading.GetAwaiter().GetResult();
            Send(id, 0);
        }
    }

    static void Accept(string name)
    {
        int id = 0;
        var listener = Listen(name, true);
        Send(0, 0);
        while (true)
        {
            listener.WaitForConnection();
            var client = listener;
            listener = Listen(name, false);
            if (Clients.Count >= 64) { client.Dispose(); continue; }
            int channel = checked(++id);
            // Reserve the slot before starting the worker. A stalled reader only fills its own queue.
            var replies = new BlockingCollection<byte[]>(64);
            Clients[channel] = replies;
            new Thread(() => Serve(channel, client, replies)) { IsBackground = true }.Start();
        }
    }

    static int Main(string[] args)
    {
        Guid id;
        if (args.Length != 1 || !Guid.TryParseExact(args[0], "N", out id)) return 1;
        new Thread(() => {
            try { Accept(@"\\.\pipe\pibrowser-" + id.ToString("N")); }
            catch (Exception error) { Console.Error.WriteLine(error.Message); Environment.Exit(1); }
        }) { IsBackground = true }.Start();
        // EOF on the parent-owned stream also closes every pipe if Electron exits unexpectedly.
        var input = new BinaryReader(Console.OpenStandardInput());
        try
        {
            while (true)
            {
                int channel = input.ReadInt32(), size = input.ReadInt32();
                if (size < 0 || size > Chunk) return 1;
                var data = input.ReadBytes(size);
                if (data.Length != size) return 1;
                BlockingCollection<byte[]> replies;
                if (!Clients.TryGetValue(channel, out replies)) continue;
                try
                {
                    if (size == 0 || !replies.TryAdd(data)) replies.CompleteAdding();
                }
                catch (InvalidOperationException) { } // Client disconnected while a reply was in flight.
            }
        }
        catch (EndOfStreamException) { return 0; }
        catch (IOException) { return 1; }
    }
}
