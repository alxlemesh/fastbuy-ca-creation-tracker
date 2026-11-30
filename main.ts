interface INodeL {
  next: INodeL | null;
  data: any;
  get get_data(): any;
}
interface Ilist {
  get(element: number): any | undefined;
  add(data: any): void;
}

class NodeL implements INodeL {
  data: any;
  next: INodeL | null;
  constructor(data: any, next: INodeL | null = null) {
    this.data = data;
    this.next = next;
  }
  get get_data() {
    return this.data;
  }
}

class Lista implements Ilist {
  #start: NodeL | null = null;
  constructor() {}
  get(element: number) {
    if (element < 0) return undefined;
    let current: INodeL | null = this.#start;
    for (let i = 0; i < element && current !== null; i++) {
      current = current.next;
    }
    return current?.data;
  }
  add(data: any) {
    const node = new NodeL(data);
    if (this.#start === null) {
      this.#start = node;
      return;
    }
    let current: INodeL = this.#start;
    while (current.next !== null) {
      current = current.next;
    }
    current.next = node;
  }
}

const main = () => {
  const list = new Lista();
  list.add('data');
  list.add(123);
  list.add(0x124);
  list.add(Symbol('hello'));
  for (let i = 0; ; i++) {
    if (!list.get(i)) break;
    console.log(list.get(i));
  }
};

main();
