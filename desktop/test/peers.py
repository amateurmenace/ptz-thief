"""In-memory endpoints shared by the single and multi-rig packet tests."""
import struct
from bigptz.raveneye import outer, envelope, inner_frames, Frame
from bigptz.visca import COMMAND, pack


class Handle:
    closed = False

    def close(self):
        self.closed = True


class FakePeer(Handle):
    def __init__(self, host="198.51.100.20"):
        self.host = host
        self.replies = []
        self.commands = []

    def connect(self, addr):
        assert addr == (self.host, 9005)

    def recv(self, size):
        if not self.replies:
            raise BlockingIOError
        return self.replies.pop(0)

    def send(self, data):
        sid, seq, kind = outer(data)
        if kind == 0:
            self.replies.append(envelope(sid, 0, b"\x01"))
        elif kind == 5:
            frame, = inner_frames(data, kind)
            if frame.recipient == 0xC9:
                reply = Frame(0xC9, 2, frame.sequence, 0xC0, 0, 0, b"\x00").encode()
                self.replies.append(envelope(sid, 1, bytes(24) + struct.pack('<H',len(reply)) + reply))
            else:
                self.commands.append(frame)
        else:
            assert kind == 4
            self.replies.append(envelope(sid, 1, bytes(26)))
        return len(data)

    def zoom(self, sid, raw):
        msg = Frame(0xDF, 2, 1, 0, 4, 0x2F, b"\x09\x00\x03"+struct.pack("<H",raw)+bytes(10))
        self.replies.append(envelope(sid, 1, bytes(24) + struct.pack('<H',len(msg.encode())) + msg.encode()))


class FakeSony(Handle):
    def __init__(self):
        self.inbound = []
        self.sent = []

    def push(self, seq, payload, peer="192.0.2.20"):
        self.inbound.append((pack(COMMAND, seq, payload), (peer, 12345)))

    def recvfrom(self,size):
        if self.inbound:
            return self.inbound.pop(0)
        raise BlockingIOError

    def sendto(self,data,addr):
        assert addr[0] == "192.0.2.20"
        self.sent.append(data)


class Focus:
    target="atem"
    one_push_available=True
    pending=last=None
    ready=False
    reason=None
    def __init__(self): self.commands=[]
    def open(self): self.ready=True
    def health(self): assert self.ready
    def close(self): self.ready=False
    def send(self,key,values):
        assert key=="focus"
        self.commands.append(values)
    def one_push(self): self.commands.append("af")
    def stop(self,key): assert key=="focus"
